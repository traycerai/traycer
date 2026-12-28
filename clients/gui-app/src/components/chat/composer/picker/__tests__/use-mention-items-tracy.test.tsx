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
import { Editor } from "@tiptap/core";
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
  PermissionRole,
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
import { composerPickerKeyDown } from "@/components/chat/composer/picker/suggestion-render";
import { useMentionItems } from "@/components/chat/composer/picker/use-mention-items";
import { buildComposerExtensions } from "@/components/chat/composer/editor/editor-config";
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
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  recentMentionPicks,
  selectMentionPickBucket,
  useMentionPickMemoryStore,
} from "@/stores/composer/mention-pick-memory-store";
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
    handle,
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

/** From here on the access list is read only when the test answers it. */
function holdAccessReads() {
  const reads: Array<{
    readonly answer: (value: ListEpicCollaboratorsResponse) => void;
    readonly fail: () => void;
  }> = [];
  listCollaborators.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        reads.push({
          answer: resolve,
          fail: () => reject(new Error("unreachable")),
        });
      }),
  );
  return reads;
}

/** What may happen to a menu while a pick is being checked. */
interface DisturbedMenu {
  readonly store: ComposerPickerStore;
  readonly open: (query: string) => void;
  readonly close: () => void;
  readonly switchTask: (taskId: string) => void;
}

/** Waits for her row and highlights it. */
async function highlightTracy(menu: {
  readonly store: ComposerPickerStore;
  readonly labels: () => ReadonlyArray<string>;
}): Promise<void> {
  await waitFor(() => {
    expect(menu.labels()).toContain("Tracy");
    expect(queryClient.isFetching()).toBe(0);
    expect(menu.store.getState().fetching).toBe(false);
  });
  act(() =>
    menu.store.getState().setActiveIndex(menu.labels().indexOf("Tracy")),
  );
}

function press(store: ComposerPickerStore): boolean {
  let committed = false;
  act(() => {
    committed = store.getState().commitActiveItem();
  });
  return committed;
}

/** Forgets what was read of her, so a new lookup would show in the mocks. */
function forgetTracyLookups(): void {
  queryClient.removeQueries({
    predicate: ({ queryKey }) =>
      queryKey.includes("epic.getTaskContexts") ||
      queryKey.includes("epic.openAssistant"),
  });
  getTaskContexts.mockClear();
  openAssistant.mockClear();
}

/** What the task's status lane does to its store on a permission change. */
function changePermission(
  handle: OpenEpicStoreHandle,
  role: PermissionRole,
): void {
  act(() => {
    handle.store.setState({
      permissionRole: role,
      permissionRevision: handle.store.getState().permissionRevision + 1,
    });
  });
}

/**
 * A menu searching "tr" whose access list has never been read, its first read
 * held, and every row list it publishes from the start.
 */
async function openOnFirstRead() {
  const reads = holdAccessReads();
  const menu = composer(TWO_BOTS);
  const published: string[] = [];
  menu.store.subscribe(() => published.push(...menu.labels()));
  menu.open("tr");
  await waitFor(() => expect(reads).toHaveLength(1));
  return { menu, reads, published };
}

const TEAM_WITH_MEMBER: CollaboratorEntry = {
  ...teamRow("owner", "environment"),
  team: {
    teamId: "team",
    teamName: "Team",
    teamMembers: [
      {
        userId: "user-trent",
        profile: {
          displayName: "Trent",
          avatarUrl: "",
          email: "trent@example.invalid",
          handle: "trent",
        },
      },
    ],
  },
};

function picksRemembered(): number {
  return recentMentionPicks(
    selectMentionPickBucket(
      useMentionPickMemoryStore.getState(),
      mockLocalHostEntry.hostId,
    ),
  ).size;
}

const editors: Editor[] = [];

/** The real composer editor over `menu`'s picker, with `text` typed into it. */
function composerEditor(store: ComposerPickerStore, text: string) {
  const submit = vi.fn();
  const element = document.createElement("div");
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    extensions: buildComposerExtensions({
      pickerStore: store,
      getPlaceholder: () => "",
      onSubmit: { current: submit },
      slashProviderId: "claude",
      getHasPastedImageBytes: () => null,
      getIngestPastedComposerImages: () => null,
    }),
    content: { type: "doc", content: [{ type: "paragraph" }] },
  });
  editors.push(editor);
  act(() => {
    editor.commands.insertContent(text);
  });
  const mentions = () => {
    const found: unknown[] = [];
    editor.state.doc.descendants((node) => {
      if (node.type.name === "mention") found.push(node.attrs);
    });
    return found;
  };
  return { editor, submit, mentions };
}

beforeEach(() => {
  useMentionPickMemoryStore.setState(
    useMentionPickMemoryStore.getInitialState(),
    true,
  );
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
    schedulingPolicy: hostRpcSchedulingPolicy,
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
  editors.splice(0).forEach((editor) => {
    editor.view.dom.parentElement?.remove();
    editor.destroy();
  });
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
    await waitFor(() => expect(menu.commit).toHaveBeenCalled());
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
    const reads = holdAccessReads();
    const menu = composer(TWO_BOTS);
    menu.openBots();
    await waitFor(() => expect(listCollaborators).toHaveBeenCalled());

    expect(menu.store.getState().loading).toBe(true);
    expect(menu.labels()).not.toContain("Tracy");
    expect(getTaskContexts).not.toHaveBeenCalled();

    act(() => reads[0].answer(access(OWNER)));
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

  it("sends one access-list read per opening, and none for typing", async () => {
    const menu = composer(TWO_BOTS);
    menu.open("");
    await answered(menu);
    expect(listCollaborators).toHaveBeenCalledTimes(1);

    menu.close();
    menu.open("");
    await answered(menu);
    expect(listCollaborators).toHaveBeenCalledTimes(2);

    for (const query of ["t", "tr", "tra"]) {
      act(() =>
        menu.store.getState().updateRange({
          sessionId: 1,
          range: { from: 0, to: query.length + 1 },
          query,
          slashScope: null,
          clientRect: null,
        }),
      );
      await answered(menu);
    }
    expect(menu.labels()).toContain("Tracy");
    expect(listCollaborators).toHaveBeenCalledTimes(2);
  });

  it("leaves her out while a kept personal answer is re-read, and after it names a team", async () => {
    const menu = composer(TWO_BOTS);
    menu.openBots();
    await highlightTracy(menu);
    menu.close();
    forgetTracyLookups();

    const reads = holdAccessReads();
    menu.openBots();
    await waitFor(() => expect(reads).toHaveLength(1));
    expect(menu.labels()).not.toContain("Tracy");
    expect(getTaskContexts).not.toHaveBeenCalled();
    expect(openAssistant).not.toHaveBeenCalled();

    act(() => reads[0].answer(access(teamRow("owner", "environment"))));
    await answered(menu);
    expect(menu.labels()).not.toContain("Tracy");
    expect(getTaskContexts).not.toHaveBeenCalled();
    expect(openAssistant).not.toHaveBeenCalled();
  });

  it("leaves her out when the re-read of a kept personal answer fails, until one succeeds", async () => {
    const menu = composer(TWO_BOTS);
    menu.openBots();
    await highlightTracy(menu);
    menu.close();

    listCollaborators.mockImplementation(() => {
      throw new Error("unreachable");
    });
    menu.openBots();
    await waitFor(() => expect(listCollaborators).toHaveBeenCalledTimes(2));
    await answered(menu);
    expect(menu.labels()).not.toContain("Tracy");

    menu.close();
    listCollaborators.mockImplementation(() => access(OWNER));
    menu.openBots();
    await waitFor(() => expect(menu.labels()).toContain("Tracy"));
  });

  it("never offers the next account its Tracy on the previous account's answer", async () => {
    const other = "user-other";
    const otherTracy = assistantTaskIdFor(other);
    getTaskContexts.mockImplementation((params) =>
      lookupAnswer({ [TRACY]: "Tracy", [otherTracy]: "Tracy" }, params),
    );
    const menu = composer(TWO_BOTS);
    menu.openBots();
    await highlightTracy(menu);
    menu.close();
    forgetTracyLookups();

    const reads = holdAccessReads();
    menu.openBots();
    await waitFor(() => expect(reads).toHaveLength(1));
    act(() => signIn(other));
    await waitFor(() => expect(reads).toHaveLength(2));
    await act(async () => {
      reads[0].answer(access(OWNER));
      await Promise.resolve();
    });
    await waitFor(() => expect(queryClient.isFetching()).toBe(1));
    expect(menu.labels()).not.toContain("Tracy");
    expect(getTaskContexts).not.toHaveBeenCalled();
    expect(openAssistant).not.toHaveBeenCalled();

    act(() => reads[1].answer(access(OWNER)));
    await waitFor(() => expect(menu.labels()).toContain("Tracy"));
    expect(menu.rows()[menu.rows().length - 1].id).toContain(otherTracy);
  });

  it("checks the owner when she is picked, and inserts nothing once it is a team", async () => {
    const menu = composer(TWO_BOTS);
    menu.open("tra");
    await highlightTracy(menu);
    forgetTracyLookups();
    const range = menu.store.getState().range;

    const reads = holdAccessReads();
    expect(press(menu.store)).toBe(false);
    await waitFor(() => expect(menu.store.getState().fetching).toBe(true));
    expect(menu.store.getState().open).toBe(true);
    expect(reads).toHaveLength(1);

    act(() => reads[0].answer(access(teamRow("owner", "environment"))));
    await answered(menu);
    expect(menu.labels()).not.toContain("Tracy");
    expect(menu.commit).not.toHaveBeenCalled();
    expect(menu.store.getState().range).toBe(range);
    expect(picksRemembered()).toBe(0);
    expect(getTaskContexts).not.toHaveBeenCalled();
    expect(openAssistant).not.toHaveBeenCalled();
  });

  it("inserts her once, at the same range, after one read says the task is still personal", async () => {
    const menu = composer(TWO_BOTS);
    menu.open("tra");
    await highlightTracy(menu);
    const range = menu.store.getState().range;
    listCollaborators.mockClear();

    expect(press(menu.store)).toBe(false);
    await waitFor(() => expect(menu.commit).toHaveBeenCalled());
    await answered(menu);

    expect(menu.commit).toHaveBeenCalledTimes(1);
    expect(menu.commit.mock.calls[0]).toMatchObject([
      { entry: { label: "Tracy" } },
    ]);
    expect(menu.store.getState().range).toBe(range);
    expect(listCollaborators).toHaveBeenCalledTimes(1);
    expect(picksRemembered()).toBe(1);
  });

  it.each<{
    readonly when: string;
    readonly disturb: (menu: DisturbedMenu) => void;
  }>([
    { when: "the menu closed", disturb: (menu) => menu.close() },
    {
      when: "the menu closed and reopened",
      disturb: (menu) => {
        menu.close();
        menu.open("tra");
      },
    },
    {
      when: "the query changed",
      disturb: (menu) =>
        act(() =>
          menu.store.getState().updateRange({
            sessionId: 1,
            range: { from: 0, to: 5 },
            query: "trac",
            slashScope: null,
            clientRect: null,
          }),
        ),
    },
    {
      when: "the step changed",
      disturb: (menu) =>
        act(() =>
          menu.store.getState().setStep({
            kind: "provider",
            providerId: "bots",
            stepId: "root",
            workspacePath: null,
          }),
        ),
    },
    {
      when: "the task switched",
      disturb: (menu) => menu.switchTask(TEAM_TASK),
    },
    {
      when: "the account switched",
      disturb: () => act(() => signIn("user-other")),
    },
    {
      when: "Tracy was switched off",
      disturb: () => {
        act(() => {
          useSettingsStore.setState({ tracyEnabled: false });
        });
      },
    },
  ])("drops the pick when $when during the check", async ({ disturb }) => {
    const menu = composer(TWO_BOTS);
    menu.open("tra");
    await highlightTracy(menu);

    const reads = holdAccessReads();
    press(menu.store);
    await waitFor(() => expect(reads).toHaveLength(1));
    listCollaborators.mockImplementation(() => access(OWNER));
    disturb(menu);
    await act(async () => {
      reads[0].answer(access(OWNER));
      await Promise.resolve();
    });
    await answered(menu);

    expect(menu.commit).not.toHaveBeenCalled();
    expect(picksRemembered()).toBe(0);
  });

  it.each<{
    readonly when: string;
    readonly disturb: (menu: DisturbedMenu) => void;
  }>([
    {
      when: "typed and deleted",
      disturb: (menu) =>
        act(() => {
          menu.store.getState().updateRange({
            sessionId: 1,
            range: { from: 0, to: 5 },
            query: "trac",
            slashScope: null,
            clientRect: null,
          });
          menu.store.getState().updateRange({
            sessionId: 1,
            range: { from: 0, to: 4 },
            query: "tra",
            slashScope: null,
            clientRect: null,
          });
        }),
    },
    {
      when: "left the step and came back",
      disturb: (menu) =>
        act(() => {
          menu.store.getState().setStep({
            kind: "provider",
            providerId: "bots",
            stepId: "root",
            workspacePath: null,
          });
          menu.store.getState().setStep({ kind: "root" });
        }),
    },
  ])(
    "drops the pick when the user $when before the check ends",
    async ({ disturb }) => {
      const menu = composer(TWO_BOTS);
      menu.open("tra");
      await highlightTracy(menu);

      const reads = holdAccessReads();
      press(menu.store);
      await waitFor(() => expect(reads).toHaveLength(1));
      listCollaborators.mockImplementation(() => access(OWNER));
      disturb(menu);
      await act(async () => {
        reads[0].answer(access(OWNER));
        await Promise.resolve();
      });
      await answered(menu);

      expect(menu.commit).not.toHaveBeenCalled();
      expect(picksRemembered()).toBe(0);
    },
  );

  it("drops the pick when the check cannot be read", async () => {
    const menu = composer(TWO_BOTS);
    menu.open("tra");
    await highlightTracy(menu);

    const reads = holdAccessReads();
    press(menu.store);
    await waitFor(() => expect(reads).toHaveLength(1));
    act(() => reads[0].fail());
    await answered(menu);

    expect(menu.labels()).not.toContain("Tracy");
    expect(menu.commit).not.toHaveBeenCalled();
    expect(picksRemembered()).toBe(0);
  });

  it.each(["Enter", "Mod-Enter"])(
    "inserts and sends nothing on a second %s while her pick is checked",
    async (chord) => {
      const menu = composer(TWO_BOTS);
      const { editor, submit, mentions } = composerEditor(menu.store, "@a");
      await highlightTracy(menu);
      const reads = holdAccessReads();

      act(() => {
        editor.commands.keyboardShortcut(chord);
      });
      await waitFor(() => expect(menu.labels()).toEqual(["alpha", "beta"]));
      act(() => {
        editor.commands.keyboardShortcut(chord);
      });

      expect(mentions()).toEqual([]);
      expect(editor.state.doc.textContent).toBe("@a");
      expect(submit).not.toHaveBeenCalled();
      expect(reads).toHaveLength(1);
    },
  );

  it("absorbs Tab on her row, and again while the checked list is empty", async () => {
    const menu = composer(TWO_BOTS);
    menu.open("tra");
    await highlightTracy(menu);
    const reads = holdAccessReads();

    const tab = (): boolean => {
      let absorbed = false;
      act(() => {
        absorbed = composerPickerKeyDown(
          menu.store,
          1,
          new KeyboardEvent("keydown", { key: "Tab" }),
        );
      });
      return absorbed;
    };

    expect(tab()).toBe(true);
    await waitFor(() => {
      expect(menu.store.getState().items).toEqual([]);
      expect(menu.store.getState().fetching).toBe(true);
    });
    expect(tab()).toBe(true);
    expect(reads).toHaveLength(1);
    expect(menu.commit).not.toHaveBeenCalled();
  });

  it("commits another bot at once, reading nothing", async () => {
    const menu = composer(TWO_BOTS);
    menu.openBots();
    await highlightTracy(menu);
    act(() =>
      menu.store.getState().setActiveIndex(menu.labels().indexOf("alpha")),
    );
    listCollaborators.mockClear();

    expect(press(menu.store)).toBe(true);
    expect(menu.commit).toHaveBeenCalledTimes(1);
    expect(listCollaborators).not.toHaveBeenCalled();
  });

  it("replaces the typed @ text with her chip once the editor's pick is checked", async () => {
    const menu = composer(TWO_BOTS);
    const { editor, mentions } = composerEditor(menu.store, "hello @tra");
    await highlightTracy(menu);

    act(() => {
      editor.commands.keyboardShortcut("Enter");
    });
    await waitFor(() => expect(mentions()).toHaveLength(1));

    expect(mentions()).toMatchObject([{ label: "Tracy" }]);
    expect(editor.state.doc.textContent).toBe("hello  ");
  });

  it("keeps the draft and cursor, and sends nothing, when the editor's pick is refused", async () => {
    const menu = composer(TWO_BOTS);
    const { editor, submit, mentions } = composerEditor(
      menu.store,
      "hello @tra",
    );
    await highlightTracy(menu);
    const cursor = editor.state.selection.from;

    const reads = holdAccessReads();
    act(() => {
      editor.commands.keyboardShortcut("Mod-Enter");
    });
    await waitFor(() => expect(reads).toHaveLength(1));
    expect(submit).not.toHaveBeenCalled();
    act(() => reads[0].answer(access(teamRow("owner", "environment"))));
    await answered(menu);

    expect(mentions()).toEqual([]);
    expect(editor.state.doc.textContent).toBe("hello @tra");
    expect(editor.state.selection.from).toBe(cursor);
    expect(submit).not.toHaveBeenCalled();
  });

  it.each<{ readonly change: string; readonly role: PermissionRole }>([
    { change: "repeats the same role", role: "owner" },
    { change: "changes the role", role: "editor" },
  ])(
    "reads the access list once, and drops her for a team owner, when a permission event $change",
    async ({ role }) => {
      const menu = composer(TWO_BOTS);
      act(() => {
        menu.handle.store.setState({ permissionRole: "owner" });
      });
      menu.openBots();
      await highlightTracy(menu);
      listCollaborators.mockClear();
      getTaskContexts.mockClear();
      openAssistant.mockClear();
      listCollaborators.mockImplementation(() =>
        access(teamRow("owner", "environment")),
      );

      changePermission(menu.handle, role);
      await answered(menu);

      expect(menu.labels()).not.toContain("Tracy");
      expect(listCollaborators).toHaveBeenCalledTimes(1);
      expect(getTaskContexts).not.toHaveBeenCalled();
      expect(openAssistant).not.toHaveBeenCalled();
    },
  );

  it.each<{
    readonly when: string;
    readonly arrange: (menu: DisturbedMenu) => void;
  }>([
    { when: "the menu is closed", arrange: (menu) => menu.close() },
    {
      when: "Tracy is switched off",
      arrange: () => {
        act(() => {
          useSettingsStore.setState({ tracyEnabled: false });
        });
      },
    },
    {
      when: "it is another task's",
      arrange: (menu) => menu.switchTask(TEAM_TASK),
    },
  ])("reads nothing on a permission event when $when", async ({ arrange }) => {
    const menu = composer(TWO_BOTS);
    menu.openBots();
    await highlightTracy(menu);
    arrange(menu);
    await answered(menu);
    listCollaborators.mockClear();

    changePermission(menu.handle, "editor");

    // A started read counts here at once, before its answer.
    expect(queryClient.isFetching()).toBe(0);
    expect(listCollaborators).not.toHaveBeenCalled();
  });

  it("never shows her from a first read that a permission event made stale", async () => {
    const { menu, reads, published } = await openOnFirstRead();

    changePermission(menu.handle, "owner");
    await waitFor(() => expect(reads).toHaveLength(2));
    await act(async () => {
      reads[0].answer(access(OWNER));
      await Promise.resolve();
    });
    expect(menu.store.getState().loading).toBe(true);
    act(() => reads[1].answer(access(TEAM_WITH_MEMBER)));
    await answered(menu);

    expect(menu.labels()).toContain("Trent");
    expect(published).not.toContain("Tracy");
    expect(getTaskContexts).not.toHaveBeenCalled();
    expect(openAssistant).not.toHaveBeenCalled();
    expect(reads).toHaveLength(2);
  });

  it("offers her once the read after the event says the task is personal", async () => {
    const { menu, reads, published } = await openOnFirstRead();

    changePermission(menu.handle, "owner");
    await waitFor(() => expect(reads).toHaveLength(2));
    await act(async () => {
      reads[0].answer(access(OWNER));
      await Promise.resolve();
    });
    expect(published).not.toContain("Tracy");
    act(() => reads[1].answer(access(OWNER)));

    await waitFor(() => expect(menu.labels()).toContain("Tracy"));
    expect(reads).toHaveLength(2);
  });

  it("leaves one read running after two events during the first", async () => {
    const { menu, reads } = await openOnFirstRead();

    changePermission(menu.handle, "owner");
    changePermission(menu.handle, "owner");
    await waitFor(() => expect(reads.length).toBeGreaterThan(1));
    await act(() => Promise.resolve());
    expect(queryClient.isFetching()).toBe(1);
    const sent = reads.length;

    act(() => reads[sent - 1].answer(access(OWNER)));
    await waitFor(() => expect(menu.labels()).toContain("Tracy"));
    await act(async () => {
      reads.slice(0, -1).forEach((read) => read.answer(access(OWNER)));
      await Promise.resolve();
    });
    await answered(menu);
    expect(reads).toHaveLength(sent);
  });

  it("leaves her out, reading no more, when the read after the event fails", async () => {
    const { menu, reads, published } = await openOnFirstRead();

    changePermission(menu.handle, "owner");
    await waitFor(() => expect(reads).toHaveLength(2));
    await act(async () => {
      reads[0].answer(access(OWNER));
      await Promise.resolve();
    });
    act(() => reads[1].fail());
    await answered(menu);

    expect(published).not.toContain("Tracy");
    expect(getTaskContexts).not.toHaveBeenCalled();
    expect(openAssistant).not.toHaveBeenCalled();
    expect(reads).toHaveLength(2);
  });
});
