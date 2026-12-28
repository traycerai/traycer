import "../../../../../../__tests__/test-browser-apis";

import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import type { OpenAssistantResponse } from "@traycer/protocol/host/epic/open-assistant";
import type {
  CollaboratorEntry,
  GetTaskContextsResponse,
  ListEpicCollaboratorsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { OrganizationBotOrderFixture } from "@/__tests__/organization-bot-order-fixtures";
import { lookupAnswer } from "@/components/chat/__tests__/agent-reference-chip-support";
import {
  createComposerPickerStore,
  type ComposerPickerStore,
} from "@/components/chat/composer/picker/composer-picker-store";
import { useMentionItems } from "@/components/chat/composer/picker/use-mention-items";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { readAssistantTaskId } from "@/hooks/epic/use-is-assistant-task";
import type { MentionMenuEntry } from "@/lib/composer/mentions";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { collaboratorEntry } from "@/lib/identity/__tests__/collaborator-fixture";
import { authQueryKeys } from "@/lib/query-keys";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsStore } from "@/stores/settings/settings-store";

const toastError = vi.hoisted(() => vi.fn());

vi.mock("sonner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sonner")>();
  return { ...actual, toast: { ...actual.toast, error: toastError } };
});
// The task list and its people are other sources' reads, not Tracy's.
vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({
    tasks: [],
    pageIdentity: "mention-page",
    refetchOnScreen: () => Promise.resolve(undefined),
  }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useHostDirectory: () => ({ findById: () => null }),
}));

const USER = "user-test";
const TRACY = assistantTaskIdFor(USER);
const TASK = "open-task";
const TEAM_TASK = "team-task";
const OTHER_HOST = remoteEntry("host-b", null);

const EDITOR = collaboratorEntry(USER, null);
const OWNER: CollaboratorEntry = { ...EDITOR, role: "owner" };

function teamRow(
  role: CollaboratorEntry["role"],
  environmentId: string | null,
): CollaboratorEntry {
  return {
    ...EDITOR,
    role,
    accessType: "organization",
    environmentId,
    user: null,
    team: { teamId: "team", teamName: "Team", teamMembers: [] },
  };
}

function access(
  ...collaborators: CollaboratorEntry[]
): ListEpicCollaboratorsResponse {
  return { collaborators, collaboratorsAvailable: true };
}

const openAssistant = vi.fn<() => OpenAssistantResponse>();
const getTaskContexts = vi.fn<(params: unknown) => GetTaskContextsResponse>();
const listCollaborators =
  vi.fn<
    (params: {
      readonly epicId: string;
    }) => ListEpicCollaboratorsResponse | Promise<ListEpicCollaboratorsResponse>
  >();
let queryClient: QueryClient;
let spine: HostClient<HostRpcRegistry>;

function signIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: "Viewer", email: "viewer@example.invalid" },
      { userId, username: "Viewer" },
      [],
    );
}

interface MenuSetup {
  readonly taskId: string;
  readonly botNames: ReadonlyArray<string>;
  readonly botOrder: ReadonlyArray<string>;
}

const TWO_BOTS: MenuSetup = {
  taskId: TASK,
  botNames: ["alpha", "beta"],
  botOrder: [],
};

/** A composer of a task holding these bots, its `@` menu not yet open. */
function composer(setup: MenuSetup) {
  warmEpic(
    setup.taskId,
    setup.botNames.map((name, index) =>
      chatProjection(name, {
        title: name,
        chatKind: "bot",
        createdAt: index,
        userId: USER,
      }),
    ),
  );
  const handle = __getOpenEpicRegistryForTests().peek(setup.taskId);
  if (handle === null) throw new Error("the task is not warm");
  const store = createComposerPickerStore();
  const commit = vi.fn();
  let currentEpicId = setup.taskId;
  const mounted = renderHook(
    (hostClient: HostClient<HostRpcRegistry>) =>
      useMentionItems({
        pickerStore: store,
        hostClient,
        mentionRoots: [],
        currentEpicId,
        currentChatId: null,
      }),
    {
      initialProps: spine.createRequester(mockLocalHostEntry),
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          <OrganizationBotOrderFixture
            botOrders={[setup.taskId, TEAM_TASK].map((taskId) => ({
              taskId,
              version: "0",
              entries: [...setup.botOrder],
            }))}
          >
            <EpicSessionContext value={handle}>
              {props.children}
            </EpicSessionContext>
          </OrganizationBotOrderFixture>
        </QueryClientProvider>
      ),
    },
  );
  const open = (query: string): void => {
    act(() => {
      store.getState().openPicker({
        sessionId: 1,
        kind: "mention",
        slashScope: null,
        slashTrigger: null,
        range: { from: 0, to: query.length + 1 },
        query,
        commit,
        dismiss: null,
        focusEditor: null,
        clientRect: null,
      });
    });
  };
  const openBots = (): void => {
    open("");
    act(() => {
      store.getState().setStep({
        kind: "provider",
        providerId: "bots",
        stepId: "root",
        workspacePath: null,
      });
    });
  };
  const rows = () =>
    store
      .getState()
      .items.flatMap((item) => (item.kind === "mention" ? [item.entry] : []));
  const labels = () => rows().map((row) => row.label);
  const close = (): void => {
    act(() => store.getState().closeSession(1));
  };
  const switchTask = (taskId: string): void => {
    currentEpicId = taskId;
    mounted.rerender(spine.createRequester(mockLocalHostEntry));
  };
  return {
    store,
    commit,
    mounted,
    open,
    openBots,
    close,
    switchTask,
    rows,
    labels,
  };
}

/** Every read has been answered, even one that left the menu no rows. */
async function answered(menu: {
  readonly store: ComposerPickerStore;
}): Promise<void> {
  await waitFor(() => {
    expect(listCollaborators).toHaveBeenCalled();
    expect(queryClient.isFetching()).toBe(0);
    expect(menu.store.getState().fetching).toBe(false);
  });
}

/** Every read the open menu started has been answered and published. */
async function settled(menu: {
  readonly store: ComposerPickerStore;
  readonly rows: () => ReadonlyArray<MentionMenuEntry>;
}): Promise<void> {
  await waitFor(() => {
    expect(menu.rows().length).toBeGreaterThan(0);
    expect(queryClient.isFetching()).toBe(0);
    expect(menu.store.getState().fetching).toBe(false);
  });
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  signIn(USER);
  useSettingsStore.setState({ tracyEnabled: true });
  openAssistant.mockReset();
  openAssistant.mockImplementation(() => ({
    epicId: readAssistantTaskId() ?? "",
    botChatId: `tracy-bot-${openAssistant.mock.calls.length}`,
  }));
  getTaskContexts.mockReset();
  getTaskContexts.mockImplementation((params) =>
    lookupAnswer({ [TRACY]: "Tracy" }, params),
  );
  listCollaborators.mockReset();
  listCollaborators.mockImplementation(() => access(OWNER));
  toastError.mockReset();
  spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === OTHER_HOST.hostId ? OTHER_HOST : mockLocalHostEntry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "tracy-mention",
      handlers: {
        "epic.openAssistant": openAssistant,
        "epic.getTaskContexts": getTaskContexts,
        "epic.listCollaborators": listCollaborators,
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  queryClient.clear();
  resetHostConnectionRegistryForTest();
  useAuthStore.getState().setSignedOut();
});

describe("Tracy in the @ menu", () => {
  it("asks nothing while closed, then is found by name and picked as a chat mention", async () => {
    const menu = composer(TWO_BOTS);
    await act(() => Promise.resolve());
    expect(getTaskContexts).not.toHaveBeenCalled();
    expect(openAssistant).not.toHaveBeenCalled();

    menu.open("tra");
    await waitFor(() => expect(menu.labels()).toContain("Tracy"));

    const index = menu.labels().indexOf("Tracy");
    act(() => menu.store.getState().setActiveIndex(index));
    act(() => {
      menu.store.getState().commitActiveItem();
    });
    expect(menu.commit.mock.calls).toMatchObject([
      [
        {
          entry: {
            action: {
              kind: "complete",
              mention: {
                contextType: "chat",
                epicId: TRACY,
                chatId: "tracy-bot-1",
                label: "Tracy",
              },
            },
          },
        },
      ],
    ]);
  });

  it.each([
    { order: "the default order", botOrder: [], bots: ["alpha", "beta"] },
    {
      order: "a custom order",
      botOrder: ["me:beta", "me:alpha"],
      bots: ["beta", "alpha"],
    },
  ])(
    "lists her once, after the task's bots in $order",
    async ({ botOrder, bots }) => {
      const menu = composer({ ...TWO_BOTS, botOrder });
      menu.openBots();
      await settled(menu);

      expect(menu.labels()).toEqual(["Back", ...bots, "Tracy"]);
      const tracy = menu.rows()[menu.rows().length - 1];
      expect(tracy.updatedAt).toBeNull();
      render(tracy.icon);
      expect(screen.getByTestId("tracy-glyph")).toBeDefined();
    },
  );

  it("offers the Bots category for her alone", async () => {
    const menu = composer({ ...TWO_BOTS, botNames: [] });
    menu.open("");

    await waitFor(() => expect(menu.labels()).toContain("Bots"));
  });

  it.each([
    {
      when: "in her own task",
      setup: { ...TWO_BOTS, taskId: TRACY },
      arrange: () => undefined,
      lookups: 0,
    },
    {
      when: "signed out",
      setup: TWO_BOTS,
      arrange: () => useAuthStore.getState().setSignedOut(),
      lookups: 0,
    },
    {
      when: "switched off",
      setup: TWO_BOTS,
      arrange: () => useSettingsStore.setState({ tracyEnabled: false }),
      lookups: 0,
    },
    {
      when: "on a team's computer",
      setup: TWO_BOTS,
      arrange: () => {
        const { hostId } = mockLocalHostEntry;
        installHostConnectionRegistrySource({
          directory: {
            findById: () => mockLocalHostEntry,
            onDirectoryChanged: () => ({ dispose: () => undefined }),
          },
          leases: null,
        });
        queryClient.setQueryData(
          authQueryKeys.hostOwnership(null, USER, hostId),
          { owner: { kind: "team", id: "team" } },
        );
        mountTestSelectionAuthority({
          localHostId: hostId,
          hosts: [{ hostId, kind: "local", teamOwned: true, route: "relay" }],
          readyComputers: [hostId],
        });
      },
      lookups: 0,
    },
    {
      when: "not created yet",
      setup: TWO_BOTS,
      arrange: () =>
        getTaskContexts.mockImplementation((params) =>
          lookupAnswer({}, params),
        ),
      lookups: 1,
    },
    {
      when: "not able to be looked up",
      setup: TWO_BOTS,
      arrange: () =>
        getTaskContexts.mockImplementation(() => {
          throw new Error("unreachable");
        }),
      lookups: 1,
    },
  ])(
    "leaves her out, creating and saying nothing, when she is $when",
    async ({ setup, arrange, lookups }) => {
      arrange();
      const menu = composer(setup);
      menu.openBots();
      await waitFor(() =>
        expect(getTaskContexts).toHaveBeenCalledTimes(lookups),
      );
      await settled(menu);

      expect(menu.labels()).toEqual(["Back", "alpha", "beta"]);
      expect(openAssistant).not.toHaveBeenCalled();
      expect(toastError).not.toHaveBeenCalled();
    },
  );

  it("leaves her out without a toast when the host refuses to open her", async () => {
    openAssistant.mockImplementation(() => {
      throw new Error("refused");
    });
    const menu = composer(TWO_BOTS);
    menu.openBots();
    await waitFor(() => expect(openAssistant).toHaveBeenCalled());
    await settled(menu);

    expect(menu.labels()).toEqual(["Back", "alpha", "beta"]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("keeps what it read for one person on one computer, and for no other", async () => {
    const other = "user-other";
    getTaskContexts.mockImplementation((params) =>
      lookupAnswer(
        { [TRACY]: "Tracy", [assistantTaskIdFor(other)]: "Tracy" },
        params,
      ),
    );
    const menu = composer(TWO_BOTS);
    const tracyRow = () => menu.rows().find((row) => row.label === "Tracy")?.id;
    const reads = async (row: string, calls: number): Promise<void> => {
      await waitFor(() => expect(tracyRow()).toBe(row));
      expect(openAssistant).toHaveBeenCalledTimes(calls);
    };

    menu.openBots();
    await reads(`chat:${TRACY}:tracy-bot-1`, 1);
    menu.close();
    menu.openBots();
    await reads(`chat:${TRACY}:tracy-bot-1`, 1);

    menu.mounted.rerender(spine.createRequester(OTHER_HOST));
    await reads(`chat:${TRACY}:tracy-bot-2`, 2);

    act(() => signIn(other));
    await reads(`chat:${assistantTaskIdFor(other)}:tracy-bot-3`, 3);
  });

  it.each([
    {
      owner: "a team, on a personal computer",
      answer: access(OWNER, teamRow("owner", "environment")),
    },
    {
      owner: "a team, as an older host answers",
      answer: access(EDITOR, teamRow("owner", null)),
    },
  ])(
    "leaves her out everywhere, asking nothing of her, when the task is owned by $owner",
    async ({ answer }) => {
      listCollaborators.mockImplementation(() => answer);
      const menu = composer({ ...TWO_BOTS, botNames: [] });

      menu.open("");
      await answered(menu);
      expect(menu.labels()).not.toContain("Bots");
      menu.close();

      menu.open("tra");
      await answered(menu);
      expect(menu.labels()).not.toContain("Tracy");
      menu.close();

      menu.openBots();
      await answered(menu);
      expect(menu.labels()).not.toContain("Tracy");

      expect(getTaskContexts).not.toHaveBeenCalled();
      expect(openAssistant).not.toHaveBeenCalled();
    },
  );

  it("offers her in a personal task shared with a team", async () => {
    listCollaborators.mockImplementation(() =>
      access(OWNER, teamRow("editor", null)),
    );
    const menu = composer(TWO_BOTS);
    menu.openBots();

    await waitFor(() => expect(menu.labels()).toContain("Tracy"));
  });

  it("shows the Bots step loading, without her, until the access list is read", async () => {
    let answer: (value: ListEpicCollaboratorsResponse) => void = () =>
      undefined;
    listCollaborators.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const menu = composer(TWO_BOTS);
    menu.openBots();
    await waitFor(() => expect(listCollaborators).toHaveBeenCalled());

    expect(menu.store.getState().loading).toBe(true);
    expect(menu.labels()).not.toContain("Tracy");
    expect(getTaskContexts).not.toHaveBeenCalled();

    act(() => answer(access(OWNER)));
    await waitFor(() => expect(menu.labels()).toContain("Tracy"));
    await waitFor(() => expect(menu.store.getState().loading).toBe(false));
  });

  it.each([
    { first: "names no owner", read: () => access(EDITOR) },
    {
      first: "fails",
      read: (): ListEpicCollaboratorsResponse => {
        throw new Error("unreachable");
      },
    },
  ])(
    "leaves her out while the access list $first, until a personal answer arrives",
    async ({ read }) => {
      listCollaborators.mockImplementation(read);
      const menu = composer(TWO_BOTS);
      menu.openBots();
      await answered(menu);

      expect(menu.labels()).toEqual(["Back", "alpha", "beta"]);
      expect(getTaskContexts).not.toHaveBeenCalled();
      expect(openAssistant).not.toHaveBeenCalled();

      listCollaborators.mockImplementation(() => access(OWNER));
      await act(() => queryClient.refetchQueries());
      await waitFor(() => expect(menu.labels()).toContain("Tracy"));
    },
  );

  it("takes her away when a later read of the access list is refused", async () => {
    const menu = composer(TWO_BOTS);
    menu.openBots();
    await waitFor(() => expect(menu.labels()).toContain("Tracy"));

    listCollaborators.mockImplementation(() => {
      throw new HostRpcError({
        code: "FORBIDDEN",
        requestId: "tracy-mention",
        method: "epic.listCollaborators",
        message: "refused",
        fatalDetails: null,
      });
    });
    await act(() => queryClient.refetchQueries());

    await waitFor(() => expect(menu.labels()).not.toContain("Tracy"));
  });

  it("drops her at once in a team task, and brings her back in the personal one", async () => {
    listCollaborators.mockImplementation(({ epicId }) =>
      epicId === TEAM_TASK
        ? access(teamRow("owner", "environment"))
        : access(OWNER),
    );
    const menu = composer(TWO_BOTS);
    menu.openBots();
    await waitFor(() => expect(menu.labels()).toContain("Tracy"));

    menu.switchTask(TEAM_TASK);
    expect(menu.labels()).not.toContain("Tracy");
    await answered(menu);
    expect(menu.labels()).not.toContain("Tracy");

    menu.switchTask(TASK);
    await waitFor(() => expect(menu.labels()).toContain("Tracy"));
    expect(openAssistant).toHaveBeenCalledTimes(1);
  });
});
