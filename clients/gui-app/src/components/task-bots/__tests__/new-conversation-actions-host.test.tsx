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
import { hostQueryKeys } from "@/lib/query-keys";

const world = vi.hoisted(() => ({
  open: vi.fn<(...args: readonly unknown[]) => void>(),
  navigate: () => undefined,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigate: () => world.navigate,
}));
vi.mock("@/lib/composer/composer-host-snapshot", () => ({
  readComposerHostIdSnapshot: () => "host-a",
  readComposerPickSnapshot: () => "host-a",
  readComposerPlacementSnapshot: () => ({ hostId: "host-a", byRule: false }),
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
let NewTaskActionHost: typeof import("../new-conversation-actions-host").NewTaskActionHost;
let startNewTask: typeof import("../new-conversation-actions").startNewTask;

beforeAll(async () => {
  vi.resetModules();
  ({ useLandingDraftStore } =
    await import("@/stores/home/landing-draft-store"));
  ({ NewTaskActionHost } = await import("../new-conversation-actions-host"));
  ({ startNewTask } = await import("../new-conversation-actions"));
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

/** The marker of the draft the last new task opened. */
function openedIntro() {
  const draftId = useLandingDraftStore.getState().activeDraftId;
  if (draftId === null) throw new Error("expected a new draft");
  return useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId)?.intro;
}

beforeEach(() => {
  world.open.mockReset();
  world.open.mockImplementation(() => {
    useLandingDraftStore.getState().createDraft(null);
  });
});

afterEach(() => {
  cleanup();
  for (const draft of useLandingDraftStore.getState().drafts) {
    useLandingDraftStore.getState().deleteDraft(draft.id);
  }
});

describe("NewTaskActionHost", () => {
  it("lets startNewTask open a new task with no task list mounted", () => {
    renderHost();

    startNewTask({ replace: true });

    expect(world.open).toHaveBeenCalledTimes(1);
    expect(world.open.mock.calls[0][0]).toBe(world.navigate);
    expect(world.open.mock.calls[0][2]).toEqual({ replace: true });
    expect(openedIntro()?.kind).toBe("task");
  });

  it("holds a new task asked for before it is mounted, and opens it once it is", () => {
    startNewTask({ replace: false });
    expect(world.open).not.toHaveBeenCalled();

    renderHost();

    expect(world.open).toHaveBeenCalledTimes(1);
    expect(openedIntro()?.kind).toBe("task");
  });

  it("opens nothing more for a new task once it is unmounted", () => {
    const view = renderHost();
    view.unmount();

    startNewTask({ replace: false });

    expect(world.open).not.toHaveBeenCalled();
    // Taken by the next mount, so no later test inherits it.
    renderHost();
    expect(world.open).toHaveBeenCalledTimes(1);
  });

  it("re-reads the environment list on window focus without the task list mounted", () => {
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
