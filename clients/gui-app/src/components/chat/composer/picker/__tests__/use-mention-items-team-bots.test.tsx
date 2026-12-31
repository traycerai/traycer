import "../../../../../../__tests__/test-browser-apis";

/**
 * The bots of a team the task's records do not hold, in the `@` menu and in a
 * mention's chip: the real cloud chat list, read through the task's session,
 * answered by a host double.
 */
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
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  HostRpcError,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { CloudChatSummaryV17 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { OrganizationBotOrderFixture } from "@/__tests__/organization-bot-order-fixtures";
import { ChatUserMessageContent } from "@/components/chat/chat-user-message-content";
import { ComposerMentionDecorator } from "@/components/chat/composer/nodes/composer-mention-decorator";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { useMentionItems } from "@/components/chat/composer/picker/use-mention-items";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { publishEnvironmentArmScope } from "@/hooks/environment/use-environment-arms";
import { mentionAttachmentFromSuggestion } from "@/lib/composer/mentions/attachments";
import type { MentionAttachment } from "@/lib/composer/types";
import {
  AsleepSandboxContext,
  type AsleepSandbox,
} from "@/lib/host/asleep-sandbox-context";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsStore } from "@/stores/settings/settings-store";

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({
    tasks: [],
    pageIdentity: "mention-page",
    refetchOnScreen: () => Promise.resolve(undefined),
  }),
}));
// The other sources of the menu have answered, with no rows.
vi.mock("@/hooks/composer/use-epic-mention-entries", () => ({
  useEpicMentionEntries: () => ({
    data: [],
    isLoading: false,
    isFetching: false,
    error: null,
    refetch: () => Promise.resolve(),
  }),
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryListQuery: () => ({
    data: [],
    isPending: false,
    isError: false,
  }),
}));
vi.mock("@/hooks/ui/use-debounced-value", () => ({
  useDebouncedValue: <T,>(value: T): T => value,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useHostDirectory: () => ({ findById: () => null }),
}));

const TASK = "team-task";
const VIEWER = "viewer";
const TEAM = "env_team";

type CloudList = ResponseOfMethod<HostRpcRegistry, "epic.listCloudChats">;
const listCloudChats = vi.fn<() => Promise<CloudList>>();
let queryClient: QueryClient;
let client: HostClient<HostRpcRegistry>;
let hostEntry: HostDirectoryEntry;
let asleep: AsleepSandbox | null;

function cloudBot(
  chatId: string,
  title: string,
  ownerUserId: string,
): CloudChatSummaryV17 {
  return {
    identity: { taskId: TASK, chatId, ownerUserId },
    ownerHostId: "their-host",
    createdAt: 100,
    visibility: "task",
    title,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 200,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    publicId: null,
    chatKind: "bot",
  };
}

/** The list is answered, or refused, only when the test does it. */
function heldList() {
  const held = Promise.withResolvers<CloudList>();
  listCloudChats.mockReturnValue(held.promise);
  return held;
}

/** The open task's session, with the host that answers the list. */
function InTask(props: {
  readonly botOrder: ReadonlyArray<string>;
  readonly children: ReactNode;
}) {
  const handle = __getOpenEpicRegistryForTests().peek(TASK);
  if (handle === null) throw new Error("the task is not warm");
  return (
    <QueryClientProvider client={queryClient}>
      <OrganizationBotOrderFixture
        botOrders={[
          { taskId: TASK, version: "0", entries: [...props.botOrder] },
        ]}
      >
        <EpicSessionContext value={handle}>
          <EpicSessionHostClientContext value={client}>
            <AsleepSandboxContext value={asleep}>
              {props.children}
            </AsleepSandboxContext>
          </EpicSessionHostClientContext>
        </EpicSessionContext>
      </OrganizationBotOrderFixture>
    </QueryClientProvider>
  );
}

function menuOf(query: string, botOrder: ReadonlyArray<string>) {
  const store = createComposerPickerStore();
  renderHook(
    () =>
      useMentionItems({
        pickerStore: store,
        hostClient: null,
        mentionRoots: [],
        currentEpicId: TASK,
        currentChatId: "own-bot",
      }),
    {
      wrapper: (props: { readonly children: ReactNode }) => (
        <InTask botOrder={botOrder}>{props.children}</InTask>
      ),
    },
  );
  const open = (): void => {
    act(() => {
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
    });
  };
  const openBots = (): void => {
    open();
    act(() => {
      store.getState().setStep({
        kind: "provider",
        providerId: "bots",
        stepId: "root",
        workspacePath: null,
      });
    });
  };
  const labels = () =>
    store
      .getState()
      .items.map((item) =>
        item.kind === "mention" ? item.entry.label : item.id,
      );
  return { store, open, openBots, labels };
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: VIEWER, userName: "Viewer", email: "viewer@example.invalid" },
      { userId: VIEWER, username: "Viewer" },
      [],
    );
  useSettingsStore.setState({ tracyEnabled: false });
  listCloudChats.mockReset();
  asleep = null;
  hostEntry = mockLocalHostEntry;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: () => hostEntry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "team-bots",
      handlers: { "epic.listCloudChats": listCloudChats },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  client = spine.createRequester(mockLocalHostEntry);
  warmEpic(TASK, [
    chatProjection("own-bot", {
      title: "Own",
      chatKind: "bot",
      createdAt: 1,
      userId: VIEWER,
    }),
    chatProjection("own-other", {
      title: "Other",
      chatKind: "bot",
      createdAt: 2,
      userId: VIEWER,
    }),
  ]);
  __getOpenEpicRegistryForTests()
    .peek(TASK)
    ?.store.setState({
      artifactRecordMode: {
        pair: "state1",
        authorityEpoch: "epoch",
        replicaGeneration: 0,
        cycle: 1,
      },
    });
});

afterEach(() => {
  cleanup();
  publishEnvironmentArmScope(null, "ready", false);
  coolAllEpics();
  queryClient.clear();
  resetHostConnectionRegistryForTest();
  useAuthStore.getState().setSignedOut();
});

describe("a team's bots the task's records do not hold", () => {
  it("asks for them only once the menu opens", async () => {
    heldList();
    const menu = menuOf("", []);
    await act(() => Promise.resolve());
    expect(listCloudChats).not.toHaveBeenCalled();

    menu.open();
    await waitFor(() => expect(listCloudChats).toHaveBeenCalledTimes(1));
  });

  it("keeps the menu open for a bot's name until the list answers, then shows the bot", async () => {
    const list = heldList();
    const menu = menuOf("deploy", []);
    menu.open();
    await waitFor(() => expect(listCloudChats).toHaveBeenCalled());
    expect(menu.store.getState()).toMatchObject({ open: true, loading: true });

    await act(async () => {
      list.resolve({ chats: [cloudBot("team-bot", "Deploy", TEAM)] });
      await list.promise;
    });

    await waitFor(() => expect(menu.labels()).toEqual(["Deploy"]));
    expect(menu.store.getState()).toMatchObject({ open: true, loading: false });
  });

  it("closes once the list has answered with no bot of that name", async () => {
    const list = heldList();
    const menu = menuOf("deploy", []);
    menu.open();
    await waitFor(() => expect(listCloudChats).toHaveBeenCalled());
    expect(menu.store.getState().open).toBe(true);

    await act(async () => {
      list.resolve({ chats: [] });
      await list.promise;
    });

    await waitFor(() => expect(menu.store.getState().open).toBe(false));
  });

  it("stays open, no longer loading, when the list could not be read", async () => {
    const list = heldList();
    const menu = menuOf("deploy", []);
    menu.open();
    await waitFor(() => expect(listCloudChats).toHaveBeenCalled());

    await act(async () => {
      list.reject(
        new HostRpcError({
          code: "RPC_ERROR",
          message: "refused",
          requestId: "team-bots",
          method: "epic.listCloudChats",
          fatalDetails: null,
        }),
      );
      await list.promise.catch(() => undefined);
    });

    await waitFor(() => expect(menu.store.getState().loading).toBe(false));
    expect(menu.store.getState().open).toBe(true);
  });

  it("closes for an older computer, which has no such list", async () => {
    listCloudChats.mockRejectedValue(
      new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "unsupported",
        requestId: "team-bots",
        method: "epic.listCloudChats",
        fatalDetails: null,
      }),
    );
    const menu = menuOf("deploy", []);
    menu.open();

    await waitFor(() => expect(menu.store.getState().open).toBe(false));
  });

  it("does not wait for a computer that cannot be reached", async () => {
    hostEntry = { ...mockLocalHostEntry, websocketUrl: null };
    const menu = menuOf("deploy", []);
    menu.open();

    await waitFor(() => expect(menu.store.getState().open).toBe(false));
    expect(listCloudChats).not.toHaveBeenCalled();
  });

  it("waits for the team's own stream while the task's sandbox sleeps", async () => {
    heldList();
    asleep = {
      hostId: mockLocalHostEntry.hostId,
      name: "Sandbox",
      listsFromIt: true,
      start: null,
    };
    publishEnvironmentArmScope(null, "directory", false);
    const menu = menuOf("deploy", []);
    menu.open();
    expect(menu.store.getState()).toMatchObject({ open: true, loading: true });

    act(() => publishEnvironmentArmScope(null, "ready", false));
    await waitFor(() => expect(menu.store.getState().open).toBe(false));
  });

  it("puts them in the person's Bots order, and leaves a bot on a teammate's own computer out", async () => {
    listCloudChats.mockResolvedValue({
      chats: [
        cloudBot("team-bot", "Deploy", TEAM),
        cloudBot("personal-bot", "Personal", "teammate"),
      ],
    });
    const menu = menuOf("", ["t:team-bot", "me:own-other"]);
    menu.openBots();

    await waitFor(() =>
      expect(menu.labels()).toEqual(["Back", "Deploy", "Other"]),
    );
  });

  it("shows a bot the task records while the menu is open", async () => {
    listCloudChats.mockResolvedValue({ chats: [] });
    const menu = menuOf("", []);
    menu.openBots();
    await waitFor(() => expect(menu.labels()).toEqual(["Back", "Other"]));

    act(() => {
      __getOpenEpicRegistryForTests()
        .peek(TASK)
        ?.store.setState(({ chats }) => ({
          chats: {
            allIds: [...chats.allIds, "new-bot"],
            byId: {
              ...chats.byId,
              "new-bot": chatProjection("new-bot", {
                title: "New one",
                chatKind: "bot",
                createdAt: 3,
                userId: VIEWER,
              }),
            },
          },
        }));
    });

    await waitFor(() =>
      expect(menu.labels()).toEqual(["Back", "Other", "New one"]),
    );
  });
});

describe("the chip of a team's chat the task's records do not hold", () => {
  const thread: CloudChatSummaryV17 = {
    ...cloudBot("team-thread", "Deploy notes", TEAM),
    chatKind: "thread",
    threadOf: "team-bot",
    parentChatId: "team-bot",
  };

  function chatMention(chatId: string): MentionAttachment {
    const mention = mentionAttachmentFromSuggestion({
      kind: "epic-chat",
      id: `chat:${TASK}:${chatId}`,
      token: `chat:${TASK}/${chatId}`,
      epicId: TASK,
      epicTitle: "Task",
      chatId,
      label: "Deploy",
      description: "Task",
      parentId: null,
      updatedAt: 0,
      archived: false,
      cloudRole: null,
    });
    if (mention === null) throw new Error(`no mention for ${chatId}`);
    return mention;
  }

  const inBox = (chatId: string): ReactNode => (
    <ComposerMentionDecorator
      density="regular"
      clipboardTwin={null}
      openable={false}
      mention={chatMention(chatId)}
    />
  );
  const sent = (chatId: string): ReactNode => (
    <ChatUserMessageContent
      openMentions={false}
      content={`Ask @chat:${TASK}/${chatId} about it`}
      attachments={[chatMention(chatId)]}
    />
  );
  function draw(chip: ReactNode): void {
    render(
      <TooltipProvider>
        <InTask botOrder={[]}>{chip}</InTask>
      </TooltipProvider>,
    );
  }

  it.each([
    ["the message box", inBox],
    ["a sent message", sent],
  ])("wears the chat's mark in %s", async (_where, chip) => {
    listCloudChats.mockResolvedValue({
      chats: [cloudBot("team-bot", "Deploy", TEAM), thread],
    });
    draw(chip("team-bot"));
    expect(await screen.findByTestId("bot-mascot-team-bot")).toBeTruthy();
    cleanup();

    draw(chip("team-thread"));
    expect(await screen.findByTestId("thread-mark")).toBeTruthy();
  });

  it("keeps the chat glyph for a chat the list does not have", async () => {
    listCloudChats.mockResolvedValue({
      chats: [cloudBot("team-bot", "Deploy", TEAM)],
    });
    draw(
      <>
        {inBox("team-bot")}
        {inBox("gone")}
      </>,
    );
    await screen.findByTestId("bot-mascot-team-bot");

    expect(document.querySelectorAll(".lucide-message-square")).toHaveLength(1);
  });

  it("takes no mark from a person's copy with the id of the team's chat", async () => {
    const copyOf = (chatId: string): CloudChatSummaryV17 => ({
      ...cloudBot(chatId, "Copy", "teammate"),
      chatKind: "thread",
      threadOf: "their-bot",
    });
    listCloudChats.mockResolvedValue({
      chats: [
        copyOf("team-bot"),
        cloudBot("team-bot", "Deploy", TEAM),
        copyOf("copied"),
      ],
    });
    draw(
      <>
        {inBox("team-bot")}
        {inBox("copied")}
      </>,
    );
    await screen.findByTestId("bot-mascot-team-bot");

    expect(document.querySelectorAll(".lucide-message-square")).toHaveLength(1);
    expect(screen.queryByTestId("thread-mark")).toBeNull();
  });

  it("asks no list for a chat the task records", async () => {
    vi.useFakeTimers();
    try {
      draw(inBox("own-bot"));
      expect(screen.getByTestId("bot-mascot-own-bot")).toBeTruthy();
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(listCloudChats).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
