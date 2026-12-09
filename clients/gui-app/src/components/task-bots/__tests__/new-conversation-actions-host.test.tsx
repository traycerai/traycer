import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import type { TaskListEnvironmentOption } from "@/components/layout/tabs/side-strip/task-list-grouping";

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
  /** How far the directory read has got: answered, and settled (answered, failed or idle). */
  read: { answered: true, settled: true },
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
let NewTaskActionHost: typeof import("../new-conversation-actions-host").NewTaskActionHost;
let startNewTask: typeof import("../new-conversation-actions").startNewTask;
let markNewDraftAsNewTask: typeof import("../new-conversation-actions").markNewDraftAsNewTask;
let NEW_TASK_ENVIRONMENTS_WAIT_MS: number;

beforeAll(async () => {
  vi.resetModules();
  ({ useLandingDraftStore } =
    await import("@/stores/home/landing-draft-store"));
  ({ useSideTabStripStore } =
    await import("@/stores/layout/side-tab-strip-store"));
  ({ NewTaskActionHost } = await import("../new-conversation-actions-host"));
  ({ startNewTask, markNewDraftAsNewTask } =
    await import("../new-conversation-actions"));
  ({ NEW_TASK_ENVIRONMENTS_WAIT_MS } =
    await import("../new-conversation-actions-host"));
});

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
  world.read = { answered: true, settled: true };
  world.open.mockReset();
  world.open.mockImplementation(() => {
    useLandingDraftStore.getState().createDraft(null);
  });
  useSideTabStripStore.setState({ excludedEnvironmentIds: [] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  for (const draft of useLandingDraftStore.getState().drafts) {
    useLandingDraftStore.getState().deleteDraft(draft.id);
  }
  useSideTabStripStore.setState({ excludedEnvironmentIds: [] });
});

describe("NewTaskActionHost", () => {
  it("lets startNewTask open a new task under the first ticked environment with no task list mounted", () => {
    useSideTabStripStore.setState({ excludedEnvironmentIds: ["personal"] });
    render(<NewTaskActionHost />);

    startNewTask({ replace: false });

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
    render(<NewTaskActionHost />);

    startNewTask({ replace: true });

    expect(world.open.mock.calls[0][2]).toEqual({ replace: true });
    expect(openedIntro()?.environment.id).toBe("personal");
  });

  it("follows the ticks: unticking the first environment moves where a new task starts", () => {
    render(<NewTaskActionHost />);
    startNewTask({ replace: false });
    expect(openedIntro()?.environment.id).toBe("personal");
    for (const draft of useLandingDraftStore.getState().drafts) {
      useLandingDraftStore.getState().deleteDraft(draft.id);
    }

    act(() => {
      useSideTabStripStore.setState({
        excludedEnvironmentIds: ["personal", "env-acme"],
      });
    });
    startNewTask({ replace: false });

    expect(openedIntro()).toMatchObject({
      kind: "task",
      environment: { id: "local:host-a", bucket: "local", hostId: "host-a" },
    });
  });

  it("follows the environments: Personal appearing in the list moves where a new task starts", () => {
    world.environments = [TEAM];
    const view = render(<NewTaskActionHost />);
    startNewTask({ replace: false });
    expect(openedIntro()?.environment.id).toBe("env-acme");
    for (const draft of useLandingDraftStore.getState().drafts) {
      useLandingDraftStore.getState().deleteDraft(draft.id);
    }

    world.environments = [PERSONAL, TEAM];
    view.rerender(<NewTaskActionHost />);
    startNewTask({ replace: false });

    expect(openedIntro()?.environment.id).toBe("personal");
  });

  it("holds a new task asked for before it is mounted, and opens it once it is", () => {
    startNewTask({ replace: false });
    expect(world.open).not.toHaveBeenCalled();

    render(<NewTaskActionHost />);

    expect(world.open).toHaveBeenCalledTimes(1);
    expect(openedIntro()?.kind).toBe("task");
  });

  it("opens nothing more for a new task once it is unmounted", () => {
    const view = render(<NewTaskActionHost />);
    view.unmount();

    startNewTask({ replace: false });

    expect(world.open).not.toHaveBeenCalled();
    // Taken by the next mount, so no later test inherits it.
    render(<NewTaskActionHost />);
    expect(world.open).toHaveBeenCalledTimes(1);
  });

  it("holds a new task while the environment directory has not answered, and opens it once when it does", () => {
    world.environments = [PERSONAL, COMPUTER];
    world.read = { answered: false, settled: false };
    const view = render(<NewTaskActionHost />);

    startNewTask({ replace: false });

    expect(world.open).not.toHaveBeenCalled();

    world.environments = [PERSONAL, TEAM, COMPUTER];
    world.read = { answered: true, settled: true };
    view.rerender(<NewTaskActionHost />);

    expect(world.open).toHaveBeenCalledTimes(1);
    expect(openedIntro()?.environment.id).toBe("personal");
  });

  it("opens a new task when the directory's read has failed, under what is known", () => {
    world.environments = [PERSONAL, COMPUTER];
    world.read = { answered: false, settled: true };
    render(<NewTaskActionHost />);

    startNewTask({ replace: false });

    expect(world.open).toHaveBeenCalledTimes(1);
    expect(openedIntro()?.environment.id).toBe("personal");
  });

  it("opens the task after the wait when the directory never answers, and not before", () => {
    vi.useFakeTimers();
    world.environments = [PERSONAL, COMPUTER];
    world.read = { answered: false, settled: false };
    render(<NewTaskActionHost />);
    startNewTask({ replace: false });

    act(() => {
      vi.advanceTimersByTime(NEW_TASK_ENVIRONMENTS_WAIT_MS - 1);
    });
    expect(world.open).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });

    expect(world.open).toHaveBeenCalledTimes(1);
    expect(openedIntro()?.environment.id).toBe("personal");
  });

  it("marks a draft the window opened on once the directory answers, under the answered environment", () => {
    world.environments = [PERSONAL, COMPUTER];
    world.read = { answered: false, settled: false };
    const view = render(<NewTaskActionHost />);
    const draftId = useLandingDraftStore.getState().createDraft(null);
    markNewDraftAsNewTask(draftId);
    expect(useLandingDraftStore.getState().drafts[0].intro).toBeUndefined();
    useSideTabStripStore.setState({ excludedEnvironmentIds: ["personal"] });

    world.environments = [PERSONAL, TEAM, COMPUTER];
    world.read = { answered: true, settled: true };
    view.rerender(<NewTaskActionHost />);

    expect(useLandingDraftStore.getState().drafts[0].intro).toMatchObject({
      kind: "task",
      environment: { id: "env-acme" },
    });
  });

  it("moves a draft marked after the wait to the answered environment when it does answer, while it is empty", () => {
    vi.useFakeTimers();
    world.environments = [PERSONAL, COMPUTER];
    world.read = { answered: false, settled: false };
    const view = render(<NewTaskActionHost />);
    const draftId = useLandingDraftStore.getState().createDraft(null);
    markNewDraftAsNewTask(draftId);
    act(() => {
      vi.advanceTimersByTime(NEW_TASK_ENVIRONMENTS_WAIT_MS);
    });
    expect(
      useLandingDraftStore.getState().drafts[0].intro?.environment.id,
    ).toBe("personal");
    useSideTabStripStore.setState({ excludedEnvironmentIds: ["personal"] });

    world.environments = [PERSONAL, TEAM, COMPUTER];
    world.read = { answered: true, settled: true };
    view.rerender(<NewTaskActionHost />);

    expect(
      useLandingDraftStore.getState().drafts[0].intro?.environment.id,
    ).toBe("env-acme");
  });
});
