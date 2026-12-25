import { StrictMode, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { OrganizationBotOrderFixture } from "@/__tests__/organization-bot-order-fixtures";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import {
  useMentionItems,
  type UseMentionItemsParams,
} from "@/components/chat/composer/picker/use-mention-items";
import {
  EpicSessionContext,
  __getOpenEpicRegistryForTests,
} from "@/lib/registries/epic-session-registry";
import type { WorkspaceEntry } from "@/lib/composer/types";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

interface WorkspaceResult {
  readonly data: ReadonlyArray<WorkspaceEntry>;
  readonly isLoading: boolean;
  readonly isFetching: boolean;
  readonly error: null;
}

const mocks = vi.hoisted(() => ({
  workspace: {
    data: [],
    isLoading: false,
    isFetching: false,
    error: null,
  } as WorkspaceResult,
  auth: { status: "signed-in" },
  github: {
    pullRequests: { rows: [], rowsHeld: false, repositories: null },
    issues: { rows: [], rowsHeld: false, repositories: null },
    supported: false,
    now: 0,
  },
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryListQuery: () => ({
    data: [],
    isPending: false,
    isError: false,
  }),
}));
vi.mock("@/hooks/composer/use-workspace-entries", () => ({
  useWorkspaceEntries: (): WorkspaceResult => mocks.workspace,
}));
vi.mock("@/hooks/composer/use-epic-mention-entries", () => ({
  useEpicMentionEntries: () => ({
    data: [],
    isLoading: false,
    isFetching: false,
    error: null,
    refetch: () => Promise.resolve(),
  }),
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => false,
  useHostMethodSchemaVersion: () => null,
}));
vi.mock("../use-github-mention-sections", () => ({
  useGithubMentionSections: () => ({
    context: mocks.github,
    chrome: null,
    loading: false,
    checking: false,
    errored: false,
  }),
}));
vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({
    tasks: [],
    pageIdentity: "mention-page",
    refetchOnScreen: () => Promise.resolve(undefined),
  }),
}));
vi.mock("@/hooks/epics/use-epic-collaborators-query", () => ({
  useEpicCollaboratorsQuery: () => ({
    data: undefined,
    error: null,
    isError: false,
    isFetching: false,
    isLoading: false,
  }),
}));
vi.mock("@/hooks/worktree/use-worktree-list-bindings-for-epic-query", () => ({
  useWorktreeListBindingsForEpicForClient: () => ({ rows: [] }),
}));
vi.mock("@/hooks/terminal/use-terminal-list-for-query", () => ({
  useTerminalListFor: () => ({
    data: undefined,
    isLoading: false,
    isFetching: false,
    error: null,
  }),
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({
    hostId: null,
    requestContextUserId: null,
    isReady: false,
    hasRpcEndpoint: false,
    canExecute: false,
  }),
}));
vi.mock("@/hooks/terminal/use-task-home-directory", () => ({
  useTaskHomeDirectory: () => null,
  useTaskHomeDirectoryFor: () => () => null,
}));
vi.mock("@/hooks/ui/use-debounced-value", () => ({
  useDebouncedValue: <T,>(value: T): T => value,
}));
vi.mock("@/stores/auth/auth-store", () => ({
  authorizesCloudCapability: (status: string) => status === "signed-in",
  useAuthStore: Object.assign(
    <T,>(selector: (state: typeof mocks.auth) => T): T => selector(mocks.auth),
    {
      getState: () => mocks.auth,
      subscribe: () => () => undefined,
    },
  ),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostDirectory: () => ({ findById: (): null => null }),
}));
vi.mock("@/lib/browser-view/sessions/browser-sessions-coordinator", () => ({
  browserSessionsCoordinatorsForEpic: () => [],
  subscribeToBrowserSessionsCoordinators: () => () => undefined,
}));

const EPIC_ID = "mention-bots-order";

function Wrapper(props: { readonly children: ReactNode }): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("task not warm");
  return (
    <OrganizationBotOrderFixture
      botOrders={[
        {
          taskId: EPIC_ID,
          version: "0",
          entries: ["me:bot-beta", "me:bot-alpha"],
        },
      ]}
    >
      <EpicSessionContext value={handle}>{props.children}</EpicSessionContext>
    </OrganizationBotOrderFixture>
  );
}

function openPicker(query: string): void {
  store.getState().openPicker({
    sessionId: 1,
    kind: "mention",
    slashScope: null,
    slashTrigger: null,
    range: { from: 0, to: query.length + 1 },
    query,
    commit: vi.fn(),
    dismiss: null,
    focusEditor: null,
    clientRect: null,
  });
}

const store = createComposerPickerStore();

afterEach(() => {
  cleanup();
  coolAllEpics();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  store.getState().closeSession(1);
});

describe("mounted Bots page order", () => {
  it("lists the open task's bots in the served order through useMentionItems", async () => {
    warmEpic(EPIC_ID, [
      chatProjection("bot-alpha", {
        title: "Alpha",
        chatKind: "bot",
        createdAt: 1,
        userId: "viewer",
      }),
      chatProjection("bot-beta", {
        title: "Beta",
        chatKind: "bot",
        createdAt: 2,
        userId: "viewer",
      }),
    ]);
    useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
    openPicker("");
    const params: UseMentionItemsParams = {
      pickerStore: store,
      hostClient: null,
      mentionRoots: [],
      currentEpicId: EPIC_ID,
      currentChatId: null,
    };
    const queryClient = new QueryClient();
    const mounted = renderHook(() => useMentionItems(params), {
      wrapper: ({ children }) => (
        <StrictMode>
          <QueryClientProvider client={queryClient}>
            <Wrapper>{children}</Wrapper>
          </QueryClientProvider>
        </StrictMode>
      ),
    });
    await waitFor(() =>
      expect(store.getState().items.length).toBeGreaterThan(0),
    );
    act(() => {
      store.getState().setStep({
        kind: "provider",
        providerId: "bots",
        stepId: "root",
        workspacePath: null,
      });
    });
    await waitFor(() => {
      expect(
        store
          .getState()
          .items.map((item) =>
            item.kind === "mention" ? item.entry.label : item.id,
          ),
      ).toEqual(["Back", "Beta", "Alpha"]);
    });
    mounted.unmount();
  });
});
