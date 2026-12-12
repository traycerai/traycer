import { createRef, useLayoutEffect, useMemo, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type {
  GetTaskContextsResponse,
  ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { CREATE_RACE_WINDOW_MS } from "@/lib/epics/session-created-epics";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import {
  hostQueryKeys,
  taskListReadKey,
} from "@/lib/query-keys/host-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { hostTaskReadOf, type HostTaskRead } from "@/lib/epics/host-task-reads";
import {
  readsForAccount,
  readsOfHost,
  useHostLocalTasksStore,
} from "@/stores/layout/host-local-tasks-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { HostLocalTasksProbes } from "../host-local-tasks-probe";
import { TaskListEnvironmentSwitcher } from "../task-list-environment-switcher";
import {
  groupTaskList,
  localEnvironmentId,
  TASK_LIST_PERSONAL_ID,
  taskListEnvironments,
  tickedEnvironmentIds,
  type TaskListGroupInput,
  type TaskListModel,
} from "../task-list-grouping";
import { useTaskListRows } from "../task-list-tab-rows";
import { newTaskSpec } from "@/components/task-bots/intro-draft-list";
import { useTaskListEnvironments } from "../use-task-list-environments";
import { NewTaskActionHost } from "@/components/task-bots/new-conversation-actions-host";
import { startNewTask } from "@/components/task-bots/new-conversation-actions";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

/**
 * A task kept only on one computer is filed under THAT computer, by what that
 * computer's own host says, asked through its own client: one group per
 * computer, named as the host pickers name it, after Personal and each team.
 * The rows here are the task list's own (`useTaskListRows`, with the list's
 * probes mounted beside them), so a group only appears when a host was asked.
 */

const PERSONAL: EnvironmentDescriptorV11 = {
  environmentId: "env-personal",
  ownerKind: "user",
  ownerId: "user-1",
  roomId: "room-personal",
  label: "Personal",
  effectiveRole: "owner",
  kind: "personal",
  hostCount: 1,
  providerHandle: null,
};

const TEAM: EnvironmentDescriptorV11 = {
  environmentId: "env-acme",
  ownerKind: "organization",
  ownerId: "org-acme",
  roomId: "room-acme",
  label: "acme",
  effectiveRole: "editor",
  kind: "team",
  hostCount: 2,
  providerHandle: "acme",
};

const DIRECTORY: readonly EnvironmentDescriptorV11[] = [PERSONAL, TEAM];

/** The app's host, the one the list is read from. */
const HOST_B = "host-b";
const HOST_A = "host-a";
const HOST_C = "host-c";
const USER_1 = "user-1";
const USER_2 = "user-2";

/**
 * Everything outside the list: which hosts have a client, their names, the
 * account, and what the cloud listing shows. A change re-renders whatever
 * reads it, as the host binding and the queries do in the app.
 */
const world = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    version: 0,
    userId: "user-1",
    online: new Set<string>(),
    labels: new Map<string, string>(),
    listing: [] as readonly unknown[],
    directoryReady: true,
    binding: {} as object,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    change: (mutate: () => void): void => {
      mutate();
      state.version += 1;
      // A new binding, as a host coming or going gives one.
      state.binding = { version: state.version };
      for (const listener of [...listeners]) listener();
    },
  };
  return state;
});

/** A host's fake client and what it keeps only on its computer. */
interface FakeHost {
  readonly keeps: Set<string>;
  /**
   * `older`: it answers as a host from before the home marker, which never
   * says where a task lives.
   */
  readonly mode: {
    older: boolean;
    /** Its next answer fails. */
    failNext: boolean;
    /** Its answers never come back. */
    hang: boolean;
    /** Every answer fails. */
    failing: boolean;
  };
  /** The tasks it cannot decide about: left out of its answers. */
  readonly undecided: Set<string>;
  /** The tasks it names factories: its own, whatever another host keeps. */
  readonly factories: Set<string>;
  /** The tasks it names but will not say anything about (the cloud denied it). */
  readonly denies: Set<string>;
  readonly teams: Set<string>;
  readonly request: Mock<
    (method: string, params: unknown) => Promise<GetTaskContextsResponse>
  >;
  readonly client: object;
}

const hosts = new Map<string, FakeHost>();

function listTaskLight(id: string, home: ListTaskLight["home"]): ListTaskLight {
  return {
    epic: {
      light: {
        id,
        title: id,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: 0,
        updatedAt: 0,
        createdBy: world.userId,
        version: "1.0.0",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned: false,
    ...(home === undefined ? {} : { home }),
  };
}

const FACTORY_KIND = {
  kind: "factory" as const,
  appearance: { color: "green" as const, mascot: null },
};

/** A listed factory, as a host's listing names one. */
function listedFactory(id: string, home: ListTaskLight["home"]): ListTaskLight {
  return { ...listTaskLight(id, home), ...FACTORY_KIND };
}

function fakeHost(hostId: string): FakeHost {
  const keeps = new Set<string>();
  const factories = new Set<string>();
  const denies = new Set<string>();
  const teams = new Set<string>();
  const mode = { older: false, failNext: false, hang: false, failing: false };
  const undecided = new Set<string>();
  const request = vi.fn(
    (method: string, params: unknown): Promise<GetTaskContextsResponse> => {
      if (mode.hang) return new Promise(() => undefined);
      if (mode.failNext || mode.failing) {
        mode.failNext = false;
        return Promise.reject(new Error("the host could not answer"));
      }
      if (method !== "epic.getTaskContexts") {
        return Promise.reject(new Error(`unexpected method: ${method}`));
      }
      const ids = (params as { taskIds: string[] }).taskIds;
      // Every id found: a host that answers for a task of the same id it
      // does not keep must still not move it.
      const tasks: GetTaskContextsResponse["tasks"] = {};
      for (const id of ids.filter((id) => !undecided.has(id))) {
        const task = listTaskLight(id, undefined);
        tasks[id] = denies.has(id)
          ? { status: "unknown", reason: "denied" }
          : {
              status: "found",
              task: teams.has(id)
                ? { ...task, ownerEnvironmentId: TEAM.environmentId }
                : task,
            };
      }
      const taskKindByTaskId = Object.fromEntries(
        ids.map((id) => [
          id,
          factories.has(id) ? FACTORY_KIND : { kind: "task" as const },
        ]),
      );
      return Promise.resolve(
        mode.older
          ? { tasks, taskKindByTaskId }
          : {
              tasks,
              taskKindByTaskId,
              localHomedTaskIds: ids.filter((id) => keeps.has(id)),
            },
      );
    },
  );
  return {
    keeps,
    mode,
    undecided,
    factories,
    denies,
    teams,
    request,
    client: {
      getActiveHostId: () => hostId,
      getRequestContextUserId: () => world.userId,
      onChange: () => () => undefined,
      request,
      requestWithSignal: request,
    },
  };
}

vi.mock("@/lib/host", async () => {
  const { useSyncExternalStore } = await import("react");
  const appClient = () => hosts.get(HOST_B)?.client ?? null;
  return {
    useHostClient: appClient,
    useHostRuntimeClient: appClient,
    useHostBinding: () => {
      useSyncExternalStore(world.subscribe, () => world.binding);
      return {
        directory: {
          findById: (hostId: string) => {
            const label = world.labels.get(hostId);
            return label === undefined ? null : { hostId, label };
          },
          onChange: (listener: () => void) => ({
            dispose: world.subscribe(listener),
          }),
        },
      };
    },
  };
});
// A host's own client by its id, while it has one.
vi.mock("@/lib/host/binding-host-client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveNamedHostClient: (_binding: unknown, hostId: string) =>
    world.online.has(hostId) ? (hosts.get(hostId)?.client ?? null) : null,
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: (
    client: { readonly getActiveHostId: () => string } | null,
  ) => ({
    hostId: client === null ? null : client.getActiveHostId(),
    isReady: client !== null,
    hasRpcEndpoint: client !== null,
    canExecute: client !== null,
    requestContextUserId: client === null ? null : world.userId,
  }),
}));
// The cloud listing, from the app's host.
vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useCloudEpicTasksQuery: () => {
      useSyncExternalStore(world.subscribe, () => world.version);
      return {
        tasks: world.listing,
        currentUserId: world.userId,
        hostId: HOST_B,
      };
    },
  };
});
// The app is on host B.
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => HOST_B,
}));
vi.mock("@/hooks/environment/use-environment-list-query", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useEnvironmentListQuery: () => {
      useSyncExternalStore(world.subscribe, () => world.version);
      return {
        data: world.directoryReady ? { environments: DIRECTORY } : undefined,
      };
    },
  };
});
vi.mock("@/hooks/environment/use-reread-environment-list-on-focus", () => ({
  useRereadEnvironmentListOnFocus: () => undefined,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigate: () => () => undefined,
}));
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  navigateToTabIntent: () => {
    useLandingDraftStore.getState().createDraft(null);
  },
}));

interface OpenTab {
  readonly epicId: string;
  /** The host its session serves it from. */
  readonly hostId: string | null;
}

const NO_DRAFTS: readonly never[] = [];
const ROW_REF = createRef<HTMLDivElement>();

/** The strip's rows and items for `open`, one lone tab each. */
function stripOf(open: readonly OpenTab[]) {
  const tabs = open.map(
    (entry) =>
      ({
        kind: "epic",
        id: `tab-${entry.epicId}`,
        epicId: entry.epicId,
        hostId: entry.hostId,
        route: `/epics/${entry.epicId}`,
        name: entry.epicId,
        icon: null,
        canClose: true,
        canDuplicate: true,
        canOpenInNewWindow: true,
      }) as const,
  );
  return {
    tabs,
    items: tabs.map((tab) => ({
      kind: "tab" as const,
      id: `item-${tab.epicId}`,
      tab,
    })),
    stripRows: tabs.map((tab, index) => ({
      itemId: `item-${tab.epicId}`,
      stripIndex: index,
      memberOffset: 0,
      groupStart: null,
      group: null,
      hidden: false as const,
    })),
  };
}

/** The task list's groups for `open`, with its switcher and its probes. */
function TaskListGroups(props: {
  readonly open: readonly OpenTab[];
}): ReactNode {
  const environments = useTaskListEnvironments();
  const excluded = useSideTabStripStore(
    (state) => state.excludedEnvironmentIds,
  );
  const tickedIds = useMemo(
    () => tickedEnvironmentIds(environments, excluded),
    [environments, excluded],
  );
  const strip = useMemo(() => stripOf(props.open), [props.open]);
  const { rows, facts } = useTaskListRows({
    ...strip,
    introDrafts: NO_DRAFTS,
    activeItemId: null,
    environments,
    tickedIds,
  });
  const model = groupTaskList({
    rows,
    environments,
    viewerId: facts.viewerId,
    tickedIds,
    openTaskId: null,
  });
  const newTask = newTaskSpec(environments, tickedIds);
  useLayoutEffect(() => {
    commits.push({
      viewerId: facts.viewerId,
      keys: filedLanes(model).map((lane) => lane.key),
    });
  });
  return (
    <>
      <TaskListEnvironmentSwitcher rowRef={ROW_REF} />
      <output
        data-testid="new-task-target"
        data-host-id={newTask.environment.hostId ?? ""}
      >
        {newTask.environment.id}
      </output>
      {filedLanes(model).map((lane) => (
        <ul
          key={lane.key}
          data-testid="task-list-group"
          data-key={lane.key}
          aria-label={lane.heading}
        >
          {lane.rows.map((row) => (
            <li key={row.id}>{row.id}</li>
          ))}
        </ul>
      ))}
      <HostLocalTasksProbes
        taskIdsByHost={facts.unkindedIdsByHost}
        userId={facts.viewerId}
      />
    </>
  );
}

let queryClient = new QueryClient();

/** Every model the list committed, with the account it was for. */
let commits: Array<{
  readonly viewerId: string | null;
  readonly keys: readonly string[];
}> = [];

/** What host `hostId` last said to `userId` about `taskId`, as the list holds it. */
function heldRead(
  userId: string,
  hostId: string,
  taskId: string,
): HostTaskRead | undefined {
  return hostTaskReadOf(
    readsOfHost(
      readsForAccount(useHostLocalTasksStore.getState(), userId),
      hostId,
    ),
    taskId,
  );
}

/**
 * An answer host `hostId` gave about `taskIds` to another read (a History
 * page, a task chip), as the query cache holds it: found, kept only there
 * for the ids in `local`, denied for those in `denied`.
 */
function cacheAnotherRead(
  hostId: string,
  taskIds: readonly string[],
  answer: {
    readonly local: readonly string[];
    readonly denied: readonly string[];
  },
): void {
  const tasks: GetTaskContextsResponse["tasks"] = {};
  for (const id of taskIds) {
    tasks[id] = answer.denied.includes(id)
      ? { status: "unknown", reason: "denied" }
      : { status: "found", task: listTaskLight(id, undefined) };
  }
  queryClient.setQueryData(
    hostQueryKeys.epicTaskContexts(hostId, world.userId, taskIds),
    { tasks, localHomedTaskIds: [...answer.local] },
  );
}

/** Lets the clock move, so a later answer is a later one. */
async function laterOn(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 5));
}

function renderList(
  open: readonly OpenTab[],
): (next: readonly OpenTab[]) => void {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TaskListGroups open={open} />
    </QueryClientProvider>,
  );
  return (next) => {
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskListGroups open={next} />
      </QueryClientProvider>,
    );
  };
}

/**
 * Each group that holds a task: its heading and its tasks' ids. Hidden ones
 * count: an open switcher menu hides the rest of the page from assistive
 * tech, and the list behind it is what is read.
 */
function filedGroups(): ReadonlyArray<readonly [string, readonly string[]]> {
  return filedUnder("aria-label").map(
    ([heading, ids]) => [heading ?? "", ids] as const,
  );
}

/**
 * The lanes of a model that hold a row: each section's factories, then its
 * tasks, keyed `<kind>:<section key>`, factories of every section first.
 */
function filedLanes<Row extends TaskListGroupInput>(
  model: TaskListModel<Row>,
): ReadonlyArray<{
  readonly key: string;
  readonly heading: string;
  readonly rows: readonly Row[];
}> {
  const lane = (
    kind: "factory" | "task",
    section: TaskListModel<Row>["sections"][number],
  ) => ({
    key: `${kind}:${section.key}`,
    heading: section.heading,
    rows: kind === "factory" ? section.factories : section.tasks,
  });
  return [
    ...model.sections.map((section) => lane("factory", section)),
    ...model.sections.map((section) => lane("task", section)),
  ].filter((candidate) => candidate.rows.length > 0);
}

/** Each group that holds a task: its section key and its tasks' ids. */
function filedKeyed(): ReadonlyArray<
  readonly [string | null, readonly string[]]
> {
  return filedUnder("data-key");
}

function filedUnder(
  attribute: "aria-label" | "data-key",
): ReadonlyArray<readonly [string | null, readonly string[]]> {
  return screen
    .queryAllByTestId("task-list-group")
    .map(
      (group) =>
        [
          group.getAttribute(attribute),
          within(group)
            .queryAllByRole("listitem", { hidden: true })
            .map((item) => item.textContent),
        ] as const,
    )
    .filter(([, ids]) => ids.length > 0);
}

function groupKeys(): readonly (string | null)[] {
  return screen
    .queryAllByTestId("task-list-group")
    .filter(
      (group) =>
        within(group).queryAllByRole("listitem", { hidden: true }).length > 0,
    )
    .map((group) => group.getAttribute("data-key"));
}

/** What host `hostId` was asked about, call by call. */
function askedOf(hostId: string): readonly (readonly string[])[] {
  return (hosts.get(hostId)?.request.mock.calls ?? []).map(
    (call) => (call[1] as { readonly taskIds: readonly string[] }).taskIds,
  );
}

function openSwitcher(): void {
  fireEvent.keyDown(screen.getByTestId("task-list-environment-switcher"), {
    key: "Enter",
  });
}

function switcherEntries(): readonly (string | null)[] {
  return screen
    .getAllByRole("menuitemcheckbox")
    .map((entry) => entry.textContent);
}

function signIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: "U", email: "u@example.com" },
      { userId, username: "U" },
      [],
    );
}

/** A host that has a client, with its directory name. */
function connect(hostId: string, label: string): FakeHost {
  const host = hosts.get(hostId) ?? fakeHost(hostId);
  hosts.set(hostId, host);
  world.change(() => {
    world.online.add(hostId);
    world.labels.set(hostId, label);
  });
  return host;
}

function disconnect(hostId: string): void {
  world.change(() => {
    world.online.delete(hostId);
  });
}

/** A's local task, filed under A: the state several cases start from. */
async function answeredByA(
  task: string,
): Promise<(next: readonly OpenTab[]) => void> {
  connect(HOST_A, "Ada's Mac").keeps.add(task);
  const rerender = renderList([{ epicId: task, hostId: HOST_A }]);
  await waitFor(() => {
    expect(filedGroups()).toEqual([["Ada's Mac", [task]]]);
  });
  return rerender;
}

/**
 * A task A serves and does not keep only on itself, answered to USER_1: the
 * answer says "not on a computer", which files it under Personal. What any
 * other account would be left with, with no answer, is A's group.
 */
async function answeredNotLocalByA(
  task: string,
): Promise<(next: readonly OpenTab[]) => void> {
  connect(HOST_A, "Ada's Mac");
  const rerender = renderList([{ epicId: task, hostId: HOST_A }]);
  await waitFor(() => {
    expect(filedKeyed()).toEqual([["task:personal", [task]]]);
  });
  expect(heldRead(USER_1, HOST_A, task)?.local).toBe(false);
  return rerender;
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  hosts.clear();
  world.change(() => {
    world.userId = USER_1;
    world.online.clear();
    world.labels.clear();
    world.listing = [];
    world.directoryReady = true;
  });
  connect(HOST_B, "Bo's PC");
  signIn(USER_1);
  useSideTabStripStore.setState({ excludedEnvironmentIds: [] });
  useHostLocalTasksStore.setState(
    useHostLocalTasksStore.getInitialState(),
    true,
  );
  commits = [];
});

afterEach(() => {
  cleanup();
  useHostLocalTasksStore.setState(
    useHostLocalTasksStore.getInitialState(),
    true,
  );
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  queryClient.clear();
  localStorage.clear();
  useAuthStore.getState().setSignedOut();
});

describe("a new task syncing to its environment", () => {
  it("starts a new task in the confirmed team while the directory is pending", () => {
    useAuthStore.setState({
      shareableTeams: [{ teamId: TEAM.ownerId, slug: "acme", avatarUrl: null }],
    });
    world.change(() => {
      world.directoryReady = false;
    });
    const factory = useLandingDraftStore
      .getState()
      .createDraftWithId("confirmed-factory", null);
    useLandingDraftStore.getState().setDraftIntro(factory, {
      kind: "factory",
      environment: {
        id: TEAM.environmentId,
        bucket: "team",
        ownerId: TEAM.ownerId,
        hostId: null,
      },
      badgeColor: "green",
      openedAt: 1,
      accountId: USER_1,
      hostId: HOST_A,
    });
    useSideTabStripStore.setState({
      excludedEnvironmentIds: [
        TASK_LIST_PERSONAL_ID,
        localEnvironmentId(HOST_B),
      ],
    });
    render(
      <QueryClientProvider client={queryClient}>
        <NewTaskActionHost />
        <TaskListEnvironmentSwitcher rowRef={ROW_REF} />
      </QueryClientProvider>,
    );
    act(() => startNewTask({ replace: false, environmentId: null }));
    const { drafts, activeDraftId } = useLandingDraftStore.getState();
    expect(
      drafts.find((draft) => draft.id === activeDraftId)?.intro,
    ).toMatchObject({
      provisional: true,
      environment: {
        id: TEAM.environmentId,
        bucket: "team",
        ownerId: TEAM.ownerId,
      },
    });
    act(() => useLandingDraftStore.getState().deleteDraft(factory));
    expect(
      useLandingDraftStore.getState().drafts.map((draft) => draft.id),
    ).toEqual([activeDraftId]);
    openSwitcher();
    expect(switcherEntries()).toContain(TEAM.label);
  });

  it("keeps the team's placement after its creating host answers nonlocal with an unbound tab", async () => {
    const task = "team-cloud-answer";
    connect(HOST_A, "Pro").teams.add(task);
    useHostLocalTasksStore.getState().beginTaskSync(USER_1, task, HOST_A, {
      teamId: TEAM.ownerId,
      environmentId: TEAM.environmentId,
    });
    renderList([{ epicId: task, hostId: null }]);
    await waitFor(() =>
      expect(useHostLocalTasksStore.getState().syncingTasks.has(task)).toBe(
        false,
      ),
    );
    expect(heldRead(USER_1, HOST_A, task)?.local).toBe(false);
    expect(askedOf(HOST_B).flat()).not.toContain(task);
    expect(groupKeys()).toEqual([`task:${TEAM.environmentId}`]);
  });

  it("keeps a personal task in Personal from opening through a local answer and cloud listing", async () => {
    const task = "new-personal";
    connect(HOST_A, "Pro").keeps.add(task);
    useHostLocalTasksStore.getState().beginTaskSync(USER_1, task, HOST_A, {
      teamId: null,
      environmentId: null,
    });

    renderList([{ epicId: task, hostId: HOST_A }]);
    expect(groupKeys()).toEqual(["task:personal"]);
    await waitFor(() => {
      expect(heldRead(USER_1, HOST_A, task)?.local).toBe(true);
    });

    act(() => {
      world.change(() => {
        world.listing = [listTaskLight(task, "cloud")];
      });
    });
    expect(groupKeys()).toEqual(["task:personal"]);
    expect(
      commits.every(
        (commit) =>
          commit.keys.length === 1 && commit.keys[0] === "task:personal",
      ),
    ).toBe(true);
  });

  it("keeps the selected team while the directory loads and the tab binds to the creating host", async () => {
    const task = "new-team-before-directory";
    connect(HOST_A, "Pro").keeps.add(task);
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: USER_1, userName: "U", email: "u@example.com" },
        { userId: USER_1, username: "U" },
        [{ teamId: TEAM.ownerId, slug: "acme", avatarUrl: null }],
      );
    world.change(() => {
      world.directoryReady = false;
    });
    useHostLocalTasksStore.getState().beginTaskSync(USER_1, task, HOST_A, {
      teamId: TEAM.ownerId,
      environmentId: TEAM.environmentId,
    });
    const rerender = renderList([{ epicId: task, hostId: null }]);
    await waitFor(() =>
      expect(heldRead(USER_1, HOST_A, task)?.local).toBe(true),
    );
    expect(groupKeys()).toEqual([`task:${TEAM.environmentId}`]);
    act(() => {
      world.change(() => {
        world.directoryReady = true;
      });
      rerender([{ epicId: task, hostId: HOST_A }]);
    });
    expect(
      commits.every(
        ({ keys }) =>
          keys.length === 1 && keys[0] === `task:${TEAM.environmentId}`,
      ),
    ).toBe(true);
  });

  it("returns a stale syncing task to its computer after the create race window", async () => {
    const task = "stale-sync";
    connect(HOST_A, "Pro").keeps.add(task);
    const rerender = renderList([{ epicId: task, hostId: HOST_A }]);
    await waitFor(() =>
      expect(heldRead(USER_1, HOST_A, task)?.local).toBe(true),
    );
    vi.useFakeTimers();
    try {
      act(() => {
        useHostLocalTasksStore.getState().beginTaskSync(USER_1, task, HOST_A, {
          teamId: null,
          environmentId: null,
        });
        rerender([{ epicId: task, hostId: null }]);
      });
      expect(groupKeys()).toEqual(["task:personal"]);
      act(() => {
        vi.advanceTimersByTime(CREATE_RACE_WINDOW_MS);
      });
      expect(groupKeys()).toEqual([`task:${localEnvironmentId(HOST_A)}`]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns to the computer when a still-local task stops syncing", async () => {
    const task = "paused-sync";
    connect(HOST_A, "Pro").keeps.add(task);
    useHostLocalTasksStore.getState().beginTaskSync(USER_1, task, HOST_A, {
      teamId: null,
      environmentId: null,
    });
    renderList([{ epicId: task, hostId: HOST_A }]);
    await waitFor(() => {
      expect(heldRead(USER_1, HOST_A, task)?.local).toBe(true);
    });
    expect(groupKeys()).toEqual(["task:personal"]);

    act(() => useHostLocalTasksStore.getState().endTaskSync(USER_1, task));

    expect(groupKeys()).toEqual([`task:${localEnvironmentId(HOST_A)}`]);
  });

  it("uses the team target until an authoritative cloud listing places the task in Personal", async () => {
    const task = "new-team";
    connect(HOST_A, "Pro").keeps.add(task);
    useHostLocalTasksStore.getState().beginTaskSync(USER_1, task, HOST_A, {
      teamId: TEAM.ownerId,
      environmentId: TEAM.environmentId,
    });

    renderList([{ epicId: task, hostId: HOST_A }]);
    expect(groupKeys()).toEqual([`task:${TEAM.environmentId}`]);
    await waitFor(() => {
      expect(heldRead(USER_1, HOST_A, task)?.local).toBe(true);
    });
    expect(groupKeys()).toEqual([`task:${TEAM.environmentId}`]);

    act(() => {
      world.change(() => {
        world.listing = [listTaskLight(task, "cloud")];
      });
    });
    await waitFor(() => expect(groupKeys()).toEqual(["task:personal"]));
    expect(
      commits.every(
        (commit) =>
          commit.keys.length === 1 &&
          (commit.keys[0] === `task:${TEAM.environmentId}` ||
            commit.keys[0] === "task:personal"),
      ),
    ).toBe(true);
  });
});

describe("a task kept only on one computer, seen from the app on another", () => {
  it("is filed under the computer whose host keeps it, asked through that host's own client", async () => {
    await answeredByA("epic-a1");

    expect(askedOf(HOST_A)).toContainEqual(["epic-a1"]);
    // The app's host is never asked about a task another host serves.
    expect(askedOf(HOST_B).flat()).not.toContain("epic-a1");
    expect(groupKeys()).toEqual([`task:${localEnvironmentId(HOST_A)}`]);
  });

  it("gives two computers of one name a group each", async () => {
    connect(HOST_A, "Mac mini").keeps.add("epic-a1");
    connect(HOST_C, "Mac mini").keeps.add("epic-c1");
    renderList([
      { epicId: "epic-a1", hostId: HOST_A },
      { epicId: "epic-c1", hostId: HOST_C },
    ]);

    await waitFor(() => {
      expect(filedGroups()).toEqual([
        ["Mac mini", ["epic-a1"]],
        ["Mac mini", ["epic-c1"]],
      ]);
    });
    expect(groupKeys()).toEqual([
      `task:${localEnvironmentId(HOST_A)}`,
      `task:${localEnvironmentId(HOST_C)}`,
    ]);
    openSwitcher();
    expect(switcherEntries()).toEqual([
      "Personal",
      "acme",
      "Bo's PC",
      "Mac mini",
      "Mac mini",
    ]);
  });

  it("stays under its computer when that host goes away, from the answer the cache still holds", async () => {
    await answeredByA("epic-a1");
    const askedBefore = askedOf(HOST_A).length;

    disconnect(HOST_A);

    await laterOn();
    // The list's read of A keeps its last answer while A has no client.
    expect(
      queryClient.getQueryData(taskListReadKey(HOST_A, USER_1)),
    ).toBeDefined();
    expect(filedGroups()).toEqual([["Ada's Mac", ["epic-a1"]]]);
    expect(askedOf(HOST_A)).toHaveLength(askedBefore);
  });

  it("keeps an answered task under its computer when a second tab of that host opens while it is away, and the new one under it too", async () => {
    const rerender = await answeredByA("epic-a1");
    disconnect(HOST_A);
    hosts.get(HOST_A)?.keeps.add("epic-a2");

    rerender([
      { epicId: "epic-a1", hostId: HOST_A },
      { epicId: "epic-a2", hostId: HOST_A },
    ]);

    await waitFor(() => {
      expect(filedGroups()).toEqual([["Ada's Mac", ["epic-a1", "epic-a2"]]]);
    });
    expect(askedOf(HOST_A).flat()).not.toContain("epic-a2");
  });

  it("asks no host anything without a cloud verdict, and files its tasks under the computer that serves them", async () => {
    connect(HOST_A, "Ada's Mac").keeps.add("epic-a1");
    useAuthStore.getState().setSignedOut();

    renderList([{ epicId: "epic-a1", hostId: HOST_A }]);

    await laterOn();
    expect(askedOf(HOST_A)).toEqual([]);
    expect(groupKeys()).toEqual([`task:${localEnvironmentId(HOST_A)}`]);
  });

  it("asks again once the open tasks change after a failed first answer", async () => {
    const hostA = connect(HOST_A, "Ada's Mac");
    hostA.keeps.add("epic-a1");
    hostA.keeps.add("epic-a2");
    hostA.mode.failNext = true;
    const rerender = renderList([{ epicId: "epic-a1", hostId: HOST_A }]);
    await waitFor(() => {
      expect(askedOf(HOST_A)).toEqual([["epic-a1"]]);
    });
    await laterOn();
    // The failed answer places nothing: the task stays under its computer.
    expect(groupKeys()).toEqual([`task:${localEnvironmentId(HOST_A)}`]);

    rerender([
      { epicId: "epic-a1", hostId: HOST_A },
      { epicId: "epic-a2", hostId: HOST_A },
    ]);

    await waitFor(() => {
      expect(filedGroups()).toEqual([["Ada's Mac", ["epic-a1", "epic-a2"]]]);
    });
    expect(askedOf(HOST_A)).toContainEqual(["epic-a1", "epic-a2"]);
  });

  it("asks once for a task the host leaves undecided, and not again in a loop", async () => {
    const hostA = connect(HOST_A, "Ada's Mac");
    hostA.keeps.add("epic-a1");
    hostA.undecided.add("epic-a2");
    renderList([
      { epicId: "epic-a1", hostId: HOST_A },
      { epicId: "epic-a2", hostId: HOST_A },
    ]);
    await waitFor(() => {
      expect(filedGroups()).toEqual([["Ada's Mac", ["epic-a1", "epic-a2"]]]);
    });
    const asked = askedOf(HOST_A).length;

    await laterOn();
    await laterOn();

    expect(askedOf(HOST_A)).toHaveLength(asked);
  });

  it("does not ask a failing host again in a loop for the same tasks", async () => {
    const hostA = connect(HOST_A, "Ada's Mac");
    hostA.mode.failing = true;
    renderList([{ epicId: "epic-a1", hostId: HOST_A }]);
    await waitFor(() => {
      expect(askedOf(HOST_A)).toHaveLength(1);
    });

    await laterOn();
    await laterOn();

    expect(askedOf(HOST_A)).toHaveLength(1);
  });

  it("asks again after a cancelled request: the answer shown is still the one for fewer tasks", async () => {
    const hostA = connect(HOST_A, "Ada's Mac");
    hostA.keeps.add("epic-a1");
    hostA.keeps.add("epic-a2");
    const both = [
      { epicId: "epic-a1", hostId: HOST_A },
      { epicId: "epic-a2", hostId: HOST_A },
    ];
    const rerender = await answeredByA("epic-a1");
    hostA.mode.hang = true;
    rerender(both);
    await waitFor(() => {
      expect(askedOf(HOST_A)).toContainEqual(["epic-a1", "epic-a2"]);
    });
    // That request is cancelled: the [a1] answer is back in place.
    await queryClient.cancelQueries({
      queryKey: taskListReadKey(HOST_A, USER_1),
    });
    cleanup();
    hostA.mode.hang = false;
    const asked = askedOf(HOST_A).length;

    renderList(both);

    await waitFor(() => {
      expect(filedGroups()).toEqual([["Ada's Mac", ["epic-a1", "epic-a2"]]]);
    });
    expect(askedOf(HOST_A).length).toBeGreaterThan(asked);
  });

  it("is under its computer while its host has been away since the start", async () => {
    hosts.set(HOST_A, fakeHost(HOST_A));
    hosts.get(HOST_A)?.keeps.add("epic-a1");
    world.change(() => {
      world.labels.set(HOST_A, "Ada's Mac");
    });
    renderList([{ epicId: "epic-a1", hostId: HOST_A }]);

    await waitFor(() => {
      expect(filedGroups()).toEqual([["Ada's Mac", ["epic-a1"]]]);
    });
    await laterOn();
    expect(filedGroups()).toEqual([["Ada's Mac", ["epic-a1"]]]);
    expect(askedOf(HOST_A)).toEqual([]);
    expect(askedOf(HOST_B).flat()).not.toContain("epic-a1");
  });

  it("is under its computer when its host is older, which says nothing about where it lives, never that it is not local", async () => {
    const hostA = connect(HOST_A, "Ada's Mac");
    hostA.keeps.add("epic-a1");
    hostA.mode.older = true;
    renderList([{ epicId: "epic-a1", hostId: HOST_A }]);

    await waitFor(() => {
      expect(askedOf(HOST_A)).toContainEqual(["epic-a1"]);
    });
    await waitFor(() => {
      expect(filedGroups()).toEqual([["Ada's Mac", ["epic-a1"]]]);
    });
    // Its row, and no answer at all about home, rather than "not local".
    await waitFor(() => {
      expect(heldRead(USER_1, HOST_A, "epic-a1")?.row).not.toBeNull();
    });
    expect(heldRead(USER_1, HOST_A, "epic-a1")?.local).toBeNull();
  });

  it("leaves its computer's group once the cloud listing shows it promoted, over the answer its host gave before", async () => {
    await answeredByA("epic-a1");
    disconnect(HOST_A);

    // Listed with no kind, so its host is still asked and still answers
    // "local" from the cache: the listing's cloud home wins over it.
    world.change(() => {
      world.listing = [listTaskLight("epic-a1", "cloud")];
    });

    await waitFor(() => {
      expect(filedKeyed()).toEqual([["task:personal", ["epic-a1"]]]);
    });
    expect(heldRead(USER_1, HOST_A, "epic-a1")?.local).toBe(true);
  });

  it("does not use one account's cached answers for another: after a switch while its host is away, it is under its computer", async () => {
    await answeredNotLocalByA("epic-a1");
    disconnect(HOST_A);

    world.change(() => {
      world.userId = USER_2;
    });
    signIn(USER_2);

    await waitFor(() => {
      expect(filedGroups()).toEqual([["Ada's Mac", ["epic-a1"]]]);
    });
    expect(heldRead(USER_2, HOST_A, "epic-a1")).toBeUndefined();
    // Nothing the other account was told is kept.
    expect(useHostLocalTasksStore.getState().accountId).toBe(USER_2);
    expect(heldRead(USER_1, HOST_A, "epic-a1")).toBeUndefined();
  });

  it("never files it by another account's answer, not even in the first model committed after the switch", async () => {
    await answeredNotLocalByA("epic-a1");
    disconnect(HOST_A);
    commits = [];

    world.change(() => {
      world.userId = USER_2;
    });
    signIn(USER_2);

    await waitFor(() => {
      expect(filedGroups()).toEqual([["Ada's Mac", ["epic-a1"]]]);
    });
    const afterSwitch = commits.filter((commit) => commit.viewerId === USER_2);
    expect(afterSwitch.length).toBeGreaterThan(0);
    // USER_1's answer put it under Personal; the new account's model never
    // does, in any commit, the first included.
    for (const commit of afterSwitch) {
      expect(commit.keys).not.toContain(`task:${TASK_LIST_PERSONAL_ID}`);
    }
  });

  it('keeps the newer answer when a tab closes: an older "local" the cache still holds does not bring it back', async () => {
    const rerender = await answeredByA("epic-a1");
    // An older "local" about a1 alone, still fresh in the cache.
    cacheAnotherRead(HOST_A, ["epic-a1"], { local: ["epic-a1"], denied: [] });
    // Promoted since: A now says it is not kept only there.
    hosts.get(HOST_A)?.keeps.delete("epic-a1");
    rerender([
      { epicId: "epic-a1", hostId: HOST_A },
      { epicId: "epic-a2", hostId: HOST_A },
    ]);
    await waitFor(() => {
      expect(groupKeys()).toEqual([`task:personal`]);
    });
    disconnect(HOST_A);
    commits = [];

    // a2 closes while A is away: nothing can ask again.
    rerender([{ epicId: "epic-a1", hostId: HOST_A }]);

    await laterOn();
    expect(filedKeyed()).toEqual([["task:personal", ["epic-a1"]]]);
    for (const commit of commits) {
      expect(commit.keys).not.toContain(`task:${localEnvironmentId(HOST_A)}`);
    }
  });

  it("is never moved by another host's lookup of it: B finding it in the cloud leaves A's own task under A", async () => {
    connect(HOST_A, "Ada's Mac").keeps.add("epic-x");
    connect(HOST_B, "Bo's PC");
    // B found the cloud row of X for some other read, and does not keep it.
    cacheAnotherRead(HOST_B, ["epic-x"], { local: [], denied: [] });
    // B's own probe reads B's task, which has nothing to do with X.
    renderList([
      { epicId: "epic-x", hostId: HOST_A },
      { epicId: "epic-y", hostId: HOST_B },
    ]);

    await waitFor(() => {
      expect(groupKeys()).toEqual([
        "task:personal",
        `task:${localEnvironmentId(HOST_A)}`,
      ]);
    });
    expect(filedGroups()).toContainEqual(["Ada's Mac", ["epic-x"]]);
    expect(
      Object.hasOwn(useHostLocalTasksStore.getState().cloudTaskIds, "epic-x"),
    ).toBe(false);
  });

  it("is never placed by an answer other reads left in the cache before the list mounted: an older denial does not beat the host's own answer", async () => {
    connect(HOST_A, "Ada's Mac").keeps.add("epic-a1");
    // A History page read a1 earlier and was denied.
    cacheAnotherRead(HOST_A, ["epic-a1"], { local: [], denied: ["epic-a1"] });

    renderList([{ epicId: "epic-a1", hostId: HOST_A }]);

    await waitFor(() => {
      expect(filedGroups()).toEqual([["Ada's Mac", ["epic-a1"]]]);
    });
  });

  it("is classified only by the host serving it: the app host's factory of the same id never moves it under Factories", async () => {
    connect(HOST_A, "Ada's Mac").keeps.add("epic-x");
    hosts.get(HOST_B)?.factories.add("epic-x");
    // The app host's own listing has its own factory of that id, kept on it.
    world.change(() => {
      world.listing = [listedFactory("epic-x", "local")];
    });
    renderList([{ epicId: "epic-x", hostId: HOST_A }]);

    await waitFor(() => {
      expect(groupKeys()).toEqual([`task:${localEnvironmentId(HOST_A)}`]);
    });
    expect(askedOf(HOST_A)).toContainEqual(["epic-x"]);
    expect(askedOf(HOST_B).flat()).not.toContain("epic-x");
  });

  it("stays out of its computer's group once a listing has shown it in the cloud, after the listing drops it", async () => {
    await answeredByA("epic-a1");
    disconnect(HOST_A);
    // A's answers are gone from the cache; the list still holds "local".
    queryClient.removeQueries({
      predicate: (query) =>
        JSON.stringify(query.queryKey).includes('"epic-a1"'),
    });
    world.change(() => {
      world.listing = [listTaskLight("epic-a1", "cloud")];
    });
    await waitFor(() => {
      expect(filedKeyed()).toEqual([["task:personal", ["epic-a1"]]]);
    });

    world.change(() => {
      world.listing = [];
    });

    await laterOn();
    expect(filedKeyed()).toEqual([["task:personal", ["epic-a1"]]]);
  });

  it("takes a host's later answer whole: a denial drops the factory row it gave before", async () => {
    const hostA = connect(HOST_A, "Ada's Mac");
    hostA.factories.add("epic-x");
    const rerender = renderList([{ epicId: "epic-x", hostId: HOST_A }]);
    await waitFor(() => {
      expect(groupKeys()).toEqual(["factory:personal"]);
    });
    hostA.denies.add("epic-x");

    // A second tab of A asks again, and A now will not say.
    rerender([
      { epicId: "epic-x", hostId: HOST_A },
      { epicId: "epic-y", hostId: HOST_A },
    ]);

    await waitFor(() => {
      expect(groupKeys()).toEqual(["task:personal"]);
    });
    expect(heldRead(USER_1, HOST_A, "epic-x")?.row).toBeNull();
  });

  it("takes the answer this window received later, even one stamped the same moment", async () => {
    await answeredByA("epic-a1");
    const query = queryClient
      .getQueryCache()
      .findAll({
        queryKey: hostQueryKeys.methodScope(HOST_A, "epic.getTaskContexts"),
      })
      .at(0);
    if (query === undefined) throw new Error("expected A's answer cached");

    // Rewritten at the very same timestamp: A no longer keeps it (and says
    // so again when the list asks, as an answer patched in place is asked).
    hosts.get(HOST_A)?.keeps.delete("epic-a1");
    queryClient.setQueryData(
      query.queryKey,
      {
        tasks: {
          "epic-a1": {
            status: "found",
            task: listTaskLight("epic-a1", undefined),
          },
        },
        taskKindByTaskId: { "epic-a1": { kind: "task" } },
        localHomedTaskIds: [],
      },
      { updatedAt: query.state.dataUpdatedAt },
    );

    await waitFor(() => {
      expect(filedKeyed()).toEqual([["task:personal", ["epic-a1"]]]);
    });
  });

  it("holds only each host's latest answer: a closed tab's task goes when the host answers again, and all of the host when its last tab goes", async () => {
    const rerender = await answeredByA("epic-a1");
    rerender([
      { epicId: "epic-a1", hostId: HOST_A },
      { epicId: "epic-a2", hostId: HOST_A },
    ]);
    await waitFor(() => {
      expect(heldRead(USER_1, HOST_A, "epic-a2")).toBeDefined();
    });

    rerender([{ epicId: "epic-a1", hostId: HOST_A }]);

    await waitFor(() => {
      expect(heldRead(USER_1, HOST_A, "epic-a2")).toBeUndefined();
    });
    expect(heldRead(USER_1, HOST_A, "epic-a1")).toBeDefined();

    rerender([]);
    await waitFor(() => {
      expect(heldRead(USER_1, HOST_A, "epic-a1")).toBeUndefined();
    });
  });

  it("goes by a cloud listing's kind, which is the same task wherever it is served", async () => {
    connect(HOST_A, "Ada's Mac");
    world.change(() => {
      world.listing = [listedFactory("epic-x", "cloud")];
    });
    renderList([{ epicId: "epic-x", hostId: HOST_A }]);

    await waitFor(() => {
      expect(groupKeys()).toEqual(["factory:personal"]);
    });
    expect(askedOf(HOST_A).flat()).not.toContain("epic-x");
  });
});

describe("which computers the list shows", () => {
  it("drops an exclusion an older build saved for the one shared Local group, and shows each computer's group", async () => {
    localStorage.setItem(
      persistKey(STORE_KEYS.sideTabStrip),
      JSON.stringify({
        state: {
          widthPx: 240,
          collapsed: false,
          excludedEnvironmentIds: ["local", TEAM.environmentId],
          factoriesFolded: false,
          tasksFolded: false,
        },
        version: 1,
      }),
    );

    await useSideTabStripStore.persist.rehydrate();

    expect(useSideTabStripStore.getState().excludedEnvironmentIds).toEqual([
      TEAM.environmentId,
    ]);
    await answeredByA("epic-a1");
  });

  it("unticking one computer hides only that computer's group, and ticking it back restores it", async () => {
    connect(HOST_A, "Ada's Mac").keeps.add("epic-a1");
    connect(HOST_C, "Cy's Mac").keeps.add("epic-c1");
    renderList([
      { epicId: "epic-a1", hostId: HOST_A },
      { epicId: "epic-c1", hostId: HOST_C },
    ]);
    await waitFor(() => {
      expect(filedGroups()).toEqual([
        ["Ada's Mac", ["epic-a1"]],
        ["Cy's Mac", ["epic-c1"]],
      ]);
    });
    openSwitcher();

    fireEvent.click(
      screen.getByRole("menuitemcheckbox", { name: "Ada's Mac" }),
    );

    expect(useSideTabStripStore.getState().excludedEnvironmentIds).toEqual([
      localEnvironmentId(HOST_A),
    ]);
    await waitFor(() => {
      expect(filedGroups()).toEqual([["Cy's Mac", ["epic-c1"]]]);
    });

    fireEvent.click(
      screen.getByRole("menuitemcheckbox", { name: "Ada's Mac" }),
    );

    expect(useSideTabStripStore.getState().excludedEnvironmentIds).toEqual([]);
    await waitFor(() => {
      expect(filedGroups()).toEqual([
        ["Ada's Mac", ["epic-a1"]],
        ["Cy's Mac", ["epic-c1"]],
      ]);
    });
  });

  it("never unticks the last group: a computer left alone stays ticked, and every group unticked in storage shows them all", async () => {
    const othersThanA = [
      "personal",
      TEAM.environmentId,
      localEnvironmentId(HOST_B),
    ];
    useSideTabStripStore.setState({ excludedEnvironmentIds: othersThanA });
    connect(HOST_A, "Ada's Mac").keeps.add("epic-a1");
    renderList([{ epicId: "epic-a1", hostId: HOST_A }]);
    // The one group ticked: its section is the one drawn.
    await waitFor(() => {
      expect(filedGroups()).toEqual([["Ada's Mac", ["epic-a1"]]]);
    });
    openSwitcher();

    fireEvent.click(
      screen.getByRole("menuitemcheckbox", { name: "Ada's Mac" }),
    );

    expect(useSideTabStripStore.getState().excludedEnvironmentIds).toEqual(
      othersThanA,
    );
    expect(filedGroups()).toEqual([["Ada's Mac", ["epic-a1"]]]);

    useSideTabStripStore.setState({
      excludedEnvironmentIds: [...othersThanA, localEnvironmentId(HOST_A)],
    });
    await waitFor(() => {
      expect(filedGroups()).toEqual([["Ada's Mac", ["epic-a1"]]]);
    });
  });
});

describe("a computer's name", () => {
  it("is one entry and one line, whatever it contains, and never runs into the next computer's", async () => {
    connect(HOST_A, "Ada's Mac\nWorkstation").keeps.add("epic-a1");
    connect(HOST_C, "Cy's Mac").keeps.add("epic-c1");
    renderList([
      { epicId: "epic-a1", hostId: HOST_A },
      { epicId: "epic-c1", hostId: HOST_C },
    ]);

    await waitFor(() => {
      expect(filedGroups()).toEqual([
        ["Ada's Mac Workstation", ["epic-a1"]],
        ["Cy's Mac", ["epic-c1"]],
      ]);
    });
    openSwitcher();
    expect(switcherEntries()).toEqual([
      "Personal",
      "acme",
      "Bo's PC",
      "Ada's Mac Workstation",
      "Cy's Mac",
    ]);
  });
});

describe("the app's own computer", () => {
  it("has its group offered with no computer-only task open, and New task can start one there", async () => {
    renderList([]);
    openSwitcher();
    expect(switcherEntries()).toEqual(["Personal", "acme", "Bo's PC"]);
    // Everything ticked: New task starts under Personal, as before.
    expect(screen.getByTestId("new-task-target").textContent).toBe("personal");

    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Personal" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "acme" }));

    await waitFor(() => {
      expect(screen.getByTestId("new-task-target").textContent).toBe(
        localEnvironmentId(HOST_B),
      );
    });
    expect(
      screen.getByTestId("new-task-target").getAttribute("data-host-id"),
    ).toBe(HOST_B);
  });
});

describe("what the list reports it files under", () => {
  it("is cleared when the list unmounts, and one list going leaves another's", async () => {
    connect(HOST_A, "Ada's Mac").keeps.add("epic-a1");
    const first = render(
      <QueryClientProvider client={queryClient}>
        <TaskListGroups open={[{ epicId: "epic-a1", hostId: HOST_A }]} />
      </QueryClientProvider>,
    );
    const second = render(
      <QueryClientProvider client={queryClient}>
        <TaskListGroups open={[{ epicId: "epic-a1", hostId: HOST_A }]} />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(useHostLocalTasksStore.getState().localGroupHostIds).toEqual([
        HOST_A,
      ]);
    });

    first.unmount();
    expect(useHostLocalTasksStore.getState().localGroupHostIds).toEqual([
      HOST_A,
    ]);

    second.unmount();
    expect(useHostLocalTasksStore.getState().localGroupHostIds).toEqual([]);
  });
});

describe("a computer's group, as the list lays it out", () => {
  function row(
    id: string,
    fields: Pick<
      TaskListGroupInput,
      | "homeLocal"
      | "localHostId"
      | "accessType"
      | "permissionUserId"
      | "creatorId"
    >,
  ): TaskListGroupInput {
    return {
      id,
      taskType: "epic",
      title: id,
      recentAt: 1,
      kind: "task",
      badgeColor: null,
      ownerEnvironmentId: undefined,
      organizationId: undefined,
      ...fields,
    };
  }

  it("comes after Personal and each team and goes by the computer's name", () => {
    expect(
      taskListEnvironments(
        [PERSONAL, TEAM],
        [{ hostId: HOST_A, label: "Ada's Mac" }],
      ).map((environment) => [environment.id, environment.label]),
    ).toEqual([
      ["personal", "Personal"],
      [TEAM.environmentId, "acme"],
      [localEnvironmentId(HOST_A), "Ada's Mac"],
    ]);
  });

  it("holds a task with no environment that lives only there, not Personal and not Shared", () => {
    const environments = taskListEnvironments(
      [PERSONAL],
      [{ hostId: HOST_A, label: "Ada's Mac" }],
    );
    const model = groupTaskList({
      rows: [
        row("mine", {
          homeLocal: false,
          localHostId: null,
          accessType: "direct",
          permissionUserId: USER_1,
          creatorId: USER_1,
        }),
        row("only-there", {
          homeLocal: true,
          localHostId: HOST_A,
          accessType: undefined,
          permissionUserId: undefined,
          creatorId: null,
        }),
      ],
      environments,
      viewerId: USER_1,
      tickedIds: new Set(environments.map((environment) => environment.id)),
      openTaskId: null,
    });
    expect(
      model.sections.map((section) => [
        section.heading,
        section.tasks.map((listed) => listed.id),
      ]),
    ).toEqual([
      ["Personal", ["mine"]],
      ["Ada's Mac", ["only-there"]],
    ]);
  });

  describe("the headings over its groups", () => {
    const environments = taskListEnvironments(
      [PERSONAL, TEAM],
      [{ hostId: HOST_A, label: "Ada's Mac" }],
    );
    const everyId = new Set(environments.map((environment) => environment.id));
    const mine = row("mine", {
      homeLocal: false,
      localHostId: null,
      accessType: "direct",
      permissionUserId: USER_1,
      creatorId: USER_1,
    });
    const inTeam = (id: string, kind: "task" | "factory") => ({
      ...row(id, {
        homeLocal: false,
        localHostId: null,
        accessType: undefined,
        permissionUserId: undefined,
        creatorId: USER_1,
      }),
      kind,
      ownerEnvironmentId: TEAM.environmentId,
    });
    const shared = row("shared", {
      homeLocal: false,
      localHostId: null,
      accessType: "direct",
      permissionUserId: USER_2,
      creatorId: USER_2,
    });
    const onComputer = row("only-there", {
      homeLocal: true,
      localHostId: HOST_A,
      accessType: undefined,
      permissionUserId: undefined,
      creatorId: null,
    });

    function sections(
      rows: readonly TaskListGroupInput[],
      tickedIds: ReadonlySet<string>,
      openTaskId: string | null,
    ): readonly (readonly [string, readonly string[]])[] {
      return groupTaskList({
        rows,
        environments,
        viewerId: USER_1,
        tickedIds,
        openTaskId,
      }).sections.map(
        (section) =>
          [
            section.heading,
            [...section.factories, ...section.tasks].map((listed) => listed.id),
          ] as const,
      );
    }

    it("draws a section for every ticked environment, empty or not, with Personal's name over it", () => {
      expect(sections([mine], everyId, null)).toEqual([
        ["Personal", ["mine"]],
        ["acme", []],
        ["Ada's Mac", []],
      ]);
    });

    it("lists a team's factory before a task of it", () => {
      expect(
        sections(
          [inTeam("t", "task"), inTeam("f", "factory")],
          everyId,
          null,
        ),
      ).toEqual([
        ["Personal", []],
        ["acme", ["f", "t"]],
        ["Ada's Mac", []],
      ]);
    });

    it("puts Shared with me last, and only while it holds a row", () => {
      expect(sections([mine, shared], everyId, null)).toEqual([
        ["Personal", ["mine"]],
        ["acme", []],
        ["Ada's Mac", []],
        ["Shared with me", ["shared"]],
      ]);
      expect(sections([mine], everyId, null).map(([name]) => name)).not.toContain(
        "Shared with me",
      );
    });

    it("keeps a computer's group with its tasks under the computer's name", () => {
      expect(sections([onComputer], everyId, null)).toContainEqual([
        "Ada's Mac",
        ["only-there"],
      ]);
    });

    it("draws only the ticked environments, and the open task's unticked one holding just that row", () => {
      expect(
        sections([mine, inTeam("t", "task")], new Set(["personal"]), "t"),
      ).toEqual([
        ["Personal", ["mine"]],
        ["acme", ["t"]],
      ]);
    });

    it("leaves an unticked environment out when its task is not the open one", () => {
      expect(
        sections([mine, inTeam("t", "task")], new Set(["personal"]), null),
      ).toEqual([["Personal", ["mine"]]]);
    });

    it("draws Personal over the open Personal task when the switcher shows only a team", () => {
      expect(sections([mine], new Set([TEAM.environmentId]), "mine")).toEqual([
        ["Personal", ["mine"]],
        ["acme", []],
      ]);
    });
  });

  it("says The host, as a host's heading does, while the computer has no name", async () => {
    connect(HOST_A, HOST_A).keeps.add("epic-a1");
    renderList([{ epicId: "epic-a1", hostId: HOST_A }]);
    await waitFor(() => {
      expect(filedGroups()).toEqual([["The host", ["epic-a1"]]]);
    });
    openSwitcher();
    expect(switcherEntries()).toEqual([
      "Personal",
      "acme",
      "Bo's PC",
      "The host",
    ]);
  });
});
