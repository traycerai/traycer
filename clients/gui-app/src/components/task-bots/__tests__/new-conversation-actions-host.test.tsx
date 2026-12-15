import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import type { TaskListEnvironmentOption } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { hostQueryKeys } from "@/lib/query-keys";

const PERSONAL: TaskListEnvironmentOption = {
  id: "personal",
  directoryId: "env-personal",
  ownerId: "user-1",
  bucket: "personal",
  label: "Personal",
  hostId: null,
};

const TEAM: TaskListEnvironmentOption = {
  id: "env-acme",
  directoryId: "env-acme",
  ownerId: "org-acme",
  bucket: "team",
  label: "acme",
  hostId: null,
};

const COMPUTER: TaskListEnvironmentOption = {
  id: "local:host-a",
  directoryId: null,
  ownerId: null,
  bucket: "local",
  label: "Ada's Mac",
  hostId: "host-a",
};

const world = vi.hoisted(() => ({
  environments: [] as readonly TaskListEnvironmentOption[],
  /** Whether the environment directory has answered. */
  read: { answered: true },
  open: vi.fn<(...args: readonly unknown[]) => void>(),
  navigate: () => undefined,
}));

// The environments the task list is built from: no list is mounted here.
vi.mock(
  "@/components/layout/tabs/side-strip/use-task-list-environments",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useTaskListEnvironmentsRead: () => ({
      environments: world.environments,
      ...world.read,
    }),
  }),
);
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigate: () => world.navigate,
}));
vi.mock("@/lib/composer/composer-host-snapshot", () => ({
  readComposerHostIdSnapshot: () => "host-a",
}));
// The new-draft navigation: the test makes the draft it would have made.
// Without the real module: the real one loads the new-task actions, which
// load this mock back.
vi.mock("@/lib/tab-navigation", () => ({
  navigateToTabIntent: (...args: readonly unknown[]) => {
    world.open(...args);
  },
}));

// The test setup has loaded the tab navigation before this file's mock
// applies, so the app's modules are loaded afresh, under it.
let useLandingDraftStore: typeof import("@/stores/home/landing-draft-store").useLandingDraftStore;
let useSideTabStripStore: typeof import("@/stores/layout/side-tab-strip-store").useSideTabStripStore;
let useAuthStore: typeof import("@/stores/auth/auth-store").useAuthStore;
let useSurfaceHostSelectionStore: typeof import("@/stores/host/surface-host-selection-store").useSurfaceHostSelectionStore;
let composerSurfaceKey: typeof import("@/stores/host/surface-host-selection-store").composerSurfaceKey;
let browserTabId: typeof import("@/lib/browser-tab-identity").browserTabId;
let setMobileApp: typeof import("@/lib/mobile-app").setMobileApp;
let installHostConnectionRegistrySource: typeof import("@traycer-clients/shared/host-client/host-connection-registry").installHostConnectionRegistrySource;
let resetHostConnectionRegistryForTest: typeof import("@traycer-clients/shared/host-client/host-connection-registry").resetHostConnectionRegistryForTest;
let NewTaskActionHost: typeof import("../new-conversation-actions-host").NewTaskActionHost;
let startNewTask: typeof import("../new-conversation-actions").startNewTask;
let markNewDraftAsNewTask: typeof import("../new-conversation-actions").markNewDraftAsNewTask;
let introDraftAdmission: typeof import("../intro-drafts").introDraftAdmission;
let introDraftOwnerNow: typeof import("../intro-drafts").introDraftOwnerNow;

beforeAll(async () => {
  vi.resetModules();
  ({ useLandingDraftStore } =
    await import("@/stores/home/landing-draft-store"));
  ({ useSideTabStripStore } =
    await import("@/stores/layout/side-tab-strip-store"));
  ({ useAuthStore } = await import("@/stores/auth/auth-store"));
  ({ useSurfaceHostSelectionStore, composerSurfaceKey } =
    await import("@/stores/host/surface-host-selection-store"));
  ({ browserTabId } = await import("@/lib/browser-tab-identity"));
  ({ setMobileApp } = await import("@/lib/mobile-app"));
  ({ installHostConnectionRegistrySource, resetHostConnectionRegistryForTest } =
    await import("@traycer-clients/shared/host-client/host-connection-registry"));
  ({ NewTaskActionHost } = await import("../new-conversation-actions-host"));
  ({ startNewTask, markNewDraftAsNewTask } =
    await import("../new-conversation-actions"));
  ({ introDraftAdmission, introDraftOwnerNow } =
    await import("../intro-drafts"));
});

function createQueryClientWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
    },
  });
  return ({ children }: { readonly children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

function renderHost() {
  return render(<NewTaskActionHost />, {
    wrapper: createQueryClientWrapper(),
  });
}

function remoteHostEntry(
  hostId: string,
  owner: HostOwnerPrincipal,
): RemoteHostDirectoryEntry {
  return {
    ...keylessDirectoryPq,
    hostId,
    label: `Host ${hostId}`,
    kind: "remote",
    websocketUrl: "wss://relay.invalid/attach",
    version: "1.2.3",
    transportDialability: "dialable",
    publicKey: `${hostId}-key`,
    relayFuseGrace: false,
    owner,
    sandbox: null,
    remoteStatus: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.2.3",
      lastSeenAt: null,
    },
  };
}

function installRemoteHostDirectory(
  initial: ReadonlyArray<readonly [string, HostOwnerPrincipal]>,
): {
  readonly publish: (
    next: ReadonlyArray<readonly [string, HostOwnerPrincipal]>,
  ) => void;
} {
  let rows = new Map<string, RemoteHostDirectoryEntry>(
    initial.map(([id, owner]) => [id, remoteHostEntry(id, owner)]),
  );
  const listeners = new Set<() => void>();
  installHostConnectionRegistrySource({
    directory: {
      findById: (id) => rows.get(id) ?? null,
      onDirectoryChanged: (listener) => {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
    },
    leases: null,
  });
  return {
    publish: (next) => {
      rows = new Map(
        next.map(([id, owner]) => [id, remoteHostEntry(id, owner)]),
      );
      for (const listener of [...listeners]) listener();
    },
  };
}

function pinComposerToHost(hostId: string): void {
  useSurfaceHostSelectionStore
    .getState()
    .setSelection(composerSurfaceKey(browserTabId()), hostId);
}

function pinComposerToRemoteHost(
  hostId: string,
  owner: HostOwnerPrincipal | null,
): void {
  installRemoteHostDirectory(owner === null ? [] : [[hostId, owner]]);
  pinComposerToHost(hostId);
}

/** The marker of the draft the last new task opened. */
function openedIntro() {
  const draftId = useLandingDraftStore.getState().activeDraftId;
  if (draftId === null) throw new Error("expected a new draft");
  return useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId)?.intro;
}

beforeEach(() => {
  world.environments = [PERSONAL, TEAM, COMPUTER];
  world.read = { answered: true };
  world.open.mockReset();
  world.open.mockImplementation(() => {
    useLandingDraftStore.getState().createDraft(null);
  });
  useSideTabStripStore.setState({ excludedEnvironmentIds: [] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setMobileApp(false);
  resetHostConnectionRegistryForTest();
  useSurfaceHostSelectionStore.getState().resetForTests();
  useAuthStore.setState({ profile: null, shareableTeams: [] });
  for (const draft of useLandingDraftStore.getState().drafts) {
    useLandingDraftStore.getState().deleteDraft(draft.id);
  }
  useSideTabStripStore.setState({ excludedEnvironmentIds: [] });
});

describe("NewTaskActionHost", () => {
  it("lets startNewTask open a new task under the first ticked environment with no task list mounted", () => {
    useSideTabStripStore.setState({ excludedEnvironmentIds: ["personal"] });
    renderHost();

    startNewTask({ replace: false, environmentId: null });

    expect(world.open).toHaveBeenCalledTimes(1);
    expect(world.open.mock.calls[0][0]).toBe(world.navigate);
    expect(openedIntro()).toMatchObject({
      kind: "task",
      environment: {
        id: "env-acme",
        bucket: "team",
        ownerId: "org-acme",
        hostId: null,
      },
    });
  });

  it("opens under Personal when every environment is ticked", () => {
    renderHost();

    startNewTask({ replace: true, environmentId: null });

    expect(world.open.mock.calls[0][2]).toEqual({ replace: true });
    expect(openedIntro()?.environment.id).toBe("personal");
  });

  it("follows the ticks: unticking the first environment moves where a new task starts", () => {
    renderHost();
    startNewTask({ replace: false, environmentId: null });
    expect(openedIntro()?.environment.id).toBe("personal");
    for (const draft of useLandingDraftStore.getState().drafts) {
      useLandingDraftStore.getState().deleteDraft(draft.id);
    }

    act(() => {
      useSideTabStripStore.setState({
        excludedEnvironmentIds: ["personal", "env-acme"],
      });
    });
    startNewTask({ replace: false, environmentId: null });

    expect(openedIntro()).toMatchObject({
      kind: "task",
      environment: { id: "local:host-a", bucket: "local", hostId: "host-a" },
    });
  });

  it("follows the environments: Personal appearing in the list moves where a new task starts", () => {
    world.environments = [TEAM];
    const view = renderHost();
    startNewTask({ replace: false, environmentId: null });
    expect(openedIntro()?.environment.id).toBe("env-acme");
    for (const draft of useLandingDraftStore.getState().drafts) {
      useLandingDraftStore.getState().deleteDraft(draft.id);
    }

    world.environments = [PERSONAL, TEAM];
    view.rerender(<NewTaskActionHost />);
    startNewTask({ replace: false, environmentId: null });

    expect(openedIntro()?.environment.id).toBe("personal");
  });

  it("holds a new task asked for before it is mounted, and opens it once it is", () => {
    startNewTask({ replace: false, environmentId: null });
    expect(world.open).not.toHaveBeenCalled();

    renderHost();

    expect(world.open).toHaveBeenCalledTimes(1);
    expect(openedIntro()?.kind).toBe("task");
  });

  it("opens nothing more for a new task once it is unmounted", () => {
    const view = renderHost();
    view.unmount();

    startNewTask({ replace: false, environmentId: null });

    expect(world.open).not.toHaveBeenCalled();
    // Taken by the next mount, so no later test inherits it.
    renderHost();
    expect(world.open).toHaveBeenCalledTimes(1);
  });

  it("opens a new task at once while the environment directory has not answered, and moves it to the answered environment when it does", () => {
    world.environments = [PERSONAL, COMPUTER];
    world.read = { answered: false };
    const view = renderHost();

    startNewTask({ replace: false, environmentId: null });

    // Not held: what is typed straight after the shortcut reaches it.
    expect(world.open).toHaveBeenCalledTimes(1);
    expect(openedIntro()?.environment.id).toBe("personal");
    useSideTabStripStore.setState({ excludedEnvironmentIds: ["personal"] });

    world.environments = [PERSONAL, TEAM, COMPUTER];
    world.read = { answered: true };
    view.rerender(<NewTaskActionHost />);

    expect(world.open).toHaveBeenCalledTimes(1);
    expect(openedIntro()?.environment.id).toBe("env-acme");
  });

  it("moves a new task the person has already typed into, while it is still open", () => {
    world.environments = [PERSONAL, COMPUTER];
    world.read = { answered: false };
    const view = renderHost();
    startNewTask({ replace: false, environmentId: null });
    const draftId = useLandingDraftStore.getState().activeDraftId;
    if (draftId === null) throw new Error("expected a new draft");
    useLandingDraftStore.getState().setDraftContent(
      draftId,
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Fix it" }] },
        ],
      },
      null,
    );
    useSideTabStripStore.setState({ excludedEnvironmentIds: ["personal"] });

    world.environments = [PERSONAL, TEAM, COMPUTER];
    world.read = { answered: true };
    view.rerender(<NewTaskActionHost />);

    expect(openedIntro()?.environment.id).toBe("env-acme");
  });

  it("leaves a new task opened under the answered directory where it was opened", () => {
    world.environments = [PERSONAL, TEAM, COMPUTER];
    const view = renderHost();
    startNewTask({ replace: false, environmentId: null });
    expect(openedIntro()?.environment.id).toBe("personal");

    useSideTabStripStore.setState({ excludedEnvironmentIds: ["personal"] });
    view.rerender(<NewTaskActionHost />);

    expect(openedIntro()?.environment.id).toBe("personal");
  });

  it("marks a draft the window opened on at once, and moves it to the answered environment when the directory answers", () => {
    world.environments = [PERSONAL, COMPUTER];
    world.read = { answered: false };
    const view = renderHost();
    const draftId = useLandingDraftStore.getState().createDraft(null);
    markNewDraftAsNewTask(draftId);
    expect(useLandingDraftStore.getState().drafts[0].intro).toMatchObject({
      kind: "task",
      environment: { id: "personal" },
    });
    useSideTabStripStore.setState({ excludedEnvironmentIds: ["personal"] });

    world.environments = [PERSONAL, TEAM, COMPUTER];
    world.read = { answered: true };
    view.rerender(<NewTaskActionHost />);

    expect(useLandingDraftStore.getState().drafts[0].intro).toMatchObject({
      kind: "task",
      environment: { id: "env-acme" },
    });
  });

  it("starts under the team's environment and admits send when the composer is on that team's computer with Personal ticked first", () => {
    const teamOwner: HostOwnerPrincipal = {
      kind: "team",
      id: "org-acme",
      name: "acme",
    };
    useAuthStore.setState({
      profile: {
        userId: "user-1",
        userName: "ada",
        email: "ada@example.com",
      },
      shareableTeams: [{ teamId: "org-acme", slug: "acme", avatarUrl: null }],
    });
    pinComposerToRemoteHost("host-acme", teamOwner);
    renderHost();

    startNewTask({ replace: false, environmentId: null });

    expect(openedIntro()).toMatchObject({
      kind: "task",
      environment: {
        id: "env-acme",
        bucket: "team",
        ownerId: "org-acme",
        hostId: null,
      },
    });
    const draftId = useLandingDraftStore.getState().activeDraftId;
    expect(
      introDraftAdmission({
        draftId,
        host: { hostId: "host-acme", owner: teamOwner, isThisComputer: false },
        sandbox: null,
      }),
    ).toBeNull();
  });

  it("starts under Personal on the signed-in user's own computer even when a team is ticked first", () => {
    useSideTabStripStore.setState({ excludedEnvironmentIds: ["personal"] });
    useAuthStore.setState({
      profile: {
        userId: "user-1",
        userName: "ada",
        email: "ada@example.com",
      },
    });
    pinComposerToRemoteHost("host-mine", { kind: "user", id: "user-1" });
    renderHost();

    startNewTask({ replace: false, environmentId: null });

    expect(openedIntro()).toMatchObject({
      kind: "task",
      environment: {
        id: "personal",
        bucket: "personal",
        ownerId: "user-1",
        hostId: null,
      },
    });
  });

  it("falls back to the first ticked environment when the composer computer's owner is not known", () => {
    useSideTabStripStore.setState({ excludedEnvironmentIds: ["personal"] });
    pinComposerToRemoteHost("host-unknown", null);
    renderHost();

    startNewTask({ replace: false, environmentId: null });

    expect(openedIntro()?.environment.id).toBe("env-acme");
  });

  it("keeps a section's own environment when environmentId is passed explicitly on a team's computer", () => {
    pinComposerToRemoteHost("host-acme", {
      kind: "team",
      id: "org-acme",
      name: "acme",
    });
    renderHost();

    startNewTask({ replace: false, environmentId: PERSONAL.id });

    expect(openedIntro()?.environment.id).toBe("personal");
  });

  it("marks a new task non-provisional when the composer computer already names its environment before the directory answers", () => {
    world.environments = [PERSONAL, COMPUTER];
    world.read = { answered: false };
    useAuthStore.setState({
      profile: {
        userId: "user-1",
        userName: "ada",
        email: "ada@example.com",
      },
    });
    pinComposerToRemoteHost("host-mine", { kind: "user", id: "user-1" });
    renderHost();

    startNewTask({ replace: false, environmentId: null });

    expect(openedIntro()?.environment.id).toBe("personal");
    expect(openedIntro()?.provisional).toBeUndefined();
  });

  it("keeps a closed-and-reopened Personal draft Personal when the composer later switches to a team computer after the directory answers", () => {
    const teamOwner: HostOwnerPrincipal = {
      kind: "team",
      id: "org-acme",
      name: "acme",
    };
    world.environments = [PERSONAL, COMPUTER];
    world.read = { answered: false };
    useAuthStore.setState({
      profile: {
        userId: "user-1",
        userName: "ada",
        email: "ada@example.com",
      },
      shareableTeams: [{ teamId: "org-acme", slug: "acme", avatarUrl: null }],
    });
    installRemoteHostDirectory([
      ["host-mine", { kind: "user", id: "user-1" }],
      ["host-acme", teamOwner],
    ]);
    pinComposerToHost("host-mine");
    const view = renderHost();

    startNewTask({ replace: false, environmentId: null });
    const draftId = useLandingDraftStore.getState().activeDraftId;
    if (draftId === null) throw new Error("expected a new draft");
    useLandingDraftStore.getState().setDraftContent(
      draftId,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Personal note" }],
          },
        ],
      },
      null,
    );
    useLandingDraftStore.getState().closeDraft(draftId);

    world.environments = [PERSONAL, TEAM, COMPUTER];
    world.read = { answered: true };
    view.rerender(<NewTaskActionHost />);
    useLandingDraftStore.getState().openDraft(draftId);
    act(() => {
      pinComposerToHost("host-acme");
    });

    const draft = useLandingDraftStore
      .getState()
      .drafts.find((candidate) => candidate.id === draftId);
    expect(draft?.intro?.environment.id).toBe("personal");
    expect(
      introDraftOwnerNow(draftId, { teamId: "org-acme", slug: "acme" }),
    ).toBeNull();
    expect(
      introDraftAdmission({
        draftId,
        host: { hostId: "host-acme", owner: teamOwner, isThisComputer: false },
        sandbox: null,
      }),
    ).not.toBeNull();
  });

  it("confirms a provisional draft to the first ticked environment even if the computer resolves to a team before the directory answers", () => {
    const teamOwner: HostOwnerPrincipal = {
      kind: "team",
      id: "org-acme",
      name: "acme",
    };
    world.environments = [PERSONAL, COMPUTER];
    world.read = { answered: false };
    useAuthStore.setState({
      profile: {
        userId: "user-1",
        userName: "ada",
        email: "ada@example.com",
      },
      shareableTeams: [{ teamId: "org-acme", slug: "acme", avatarUrl: null }],
    });
    const directory = installRemoteHostDirectory([]);
    pinComposerToHost("host-pending");
    const view = renderHost();

    startNewTask({ replace: false, environmentId: null });
    const draftId = useLandingDraftStore.getState().activeDraftId;
    if (draftId === null) throw new Error("expected a new draft");
    expect(openedIntro()?.provisional).toBe(true);
    useLandingDraftStore.getState().setDraftContent(
      draftId,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Personal note" }],
          },
        ],
      },
      null,
    );

    act(() => {
      directory.publish([["host-pending", teamOwner]]);
    });
    world.environments = [PERSONAL, TEAM, COMPUTER];
    world.read = { answered: true };
    view.rerender(<NewTaskActionHost />);

    const draft = useLandingDraftStore
      .getState()
      .drafts.find((candidate) => candidate.id === draftId);
    expect(draft?.intro?.environment.id).toBe("personal");
    expect(draft?.intro?.provisional).toBeUndefined();
    expect(
      introDraftOwnerNow(draftId, { teamId: "org-acme", slug: "acme" }),
    ).toBeNull();
    expect(
      introDraftAdmission({
        draftId,
        host: {
          hostId: "host-pending",
          owner: teamOwner,
          isThisComputer: false,
        },
        sandbox: null,
      }),
    ).not.toBeNull();
  });

  it("on the installed phone app, starts under Personal on a team computer when Personal is ticked first", () => {
    setMobileApp(true);
    pinComposerToRemoteHost("host-acme", {
      kind: "team",
      id: "org-acme",
      name: "acme",
    });
    renderHost();

    startNewTask({ replace: false, environmentId: null });

    expect(openedIntro()?.environment.id).toBe("personal");
  });

  it("on the installed phone app, starts under the ticked team on the person's own computer", () => {
    setMobileApp(true);
    useSideTabStripStore.setState({ excludedEnvironmentIds: ["personal"] });
    useAuthStore.setState({
      profile: {
        userId: "user-1",
        userName: "ada",
        email: "ada@example.com",
      },
    });
    pinComposerToRemoteHost("host-mine", { kind: "user", id: "user-1" });
    renderHost();

    startNewTask({ replace: false, environmentId: null });

    expect(openedIntro()?.environment.id).toBe("env-acme");
  });

  it("re-reads the environment list on window focus without the switcher mounted", () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Infinity },
      },
    });
    const envListKey = hostQueryKeys.method(
      "cloud-env",
      "environment.list",
      {},
    );
    queryClient.setQueryData(envListKey, { environments: [] });
    expect(queryClient.getQueryState(envListKey)?.isInvalidated).toBe(false);

    render(
      <QueryClientProvider client={queryClient}>
        <NewTaskActionHost />
      </QueryClientProvider>,
    );

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(queryClient.getQueryState(envListKey)?.isInvalidated).toBe(true);
    queryClient.clear();
  });
});
