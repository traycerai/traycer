import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { toast } from "sonner";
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
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  mockInProcessHostEntry,
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { ArchiveBotDialog } from "@/components/task-bots/archive-bot-dialog";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  forgetEndedSandboxes,
  recordEndedSandboxes,
} from "@/stores/sandboxes/listed-sandbox-states-store";
import {
  disposeAllOpenEpicSessions,
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { createRulesServer } from "@/components/task-bots/__tests__/bot-rules-test-support";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { useBotLeavingStore } from "@/stores/task-bots/bot-leaving-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { fixtureTreeSlice } from "@/__tests__/browser/chat-tree-fixture-session";

/**
 * What the Archive bot confirm draws in its "Still working" list, where each
 * working chat keeps its spinner and wears its own mark beside its name, and
 * what archiving does with a chat's tile that holds a comment not sent yet.
 */

const spineRef = vi.hoisted<{ value: HostClient<HostRpcRegistry> | null }>(
  () => ({ value: null }),
);

// These dialog cases supply an already-answered chat list by hand.
vi.mock("@/hooks/chats/use-whole-chat-list-confirmation", () => ({
  useWholeChatListConfirmation: () => ({ ready: true, canConfirm: () => true }),
}));

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => {
    if (spineRef.value === null) throw new Error("no host client");
    return spineRef.value;
  },
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
}));

const TASK_ID = "archive-bot-task";
const BOT_ID = "archive-bot-bot";
const SIBLING_ID = "archive-bot-sibling";
const THREAD_ID = "archive-bot-thread";
const WORKER_ID = "archive-bot-worker";
const HOST_ID = mockLocalHostEntry.hostId;

const CHATS: ReadonlyArray<ChatProjection> = [
  chatProjection(BOT_ID, {
    title: "Release helper",
    hostId: HOST_ID,
    chatKind: "bot",
  }),
  chatProjection(SIBLING_ID, {
    title: "Docs helper",
    hostId: HOST_ID,
    chatKind: "bot",
  }),
  chatProjection(THREAD_ID, {
    title: "Changelog thread",
    hostId: HOST_ID,
    parentId: BOT_ID,
    threadOf: BOT_ID,
    chatKind: "thread",
  }),
  chatProjection(WORKER_ID, {
    title: "Notes worker",
    hostId: HOST_ID,
    parentId: THREAD_ID,
    parentKind: "chat",
  }),
];

/** A sandbox whose row the directory still holds after its destroy. */
function destroyedSandbox(
  hostId: string,
  state: "destroying" | "destroyed",
): RemoteHostDirectoryEntry {
  const entry = sandboxHostEntry(hostId, null);
  if (entry.sandbox === null) throw new Error("expected sandbox facts");
  return { ...entry, sandbox: { ...entry.sandbox, state } };
}

const DIRECTORY: ReadonlyArray<HostDirectoryEntry> = [
  mockLocalHostEntry,
  mockRemoteHostEntry,
  mockInProcessHostEntry,
  destroyedSandbox("listed-destroying", "destroying"),
  destroyedSandbox("listed-destroyed", "destroyed"),
];

/**
 * The owner another host archived each chat for; a chat not named here is
 * archived by its own host.
 */
const requestedOwners = new Map<string, string>();

/** The host each chat runs on, where that isn't {@link HOST_ID}. */
const chatHosts = new Map<string, string>();

/** Why an owner's list can't be read back after an archive. */
let listFailure = new Error("refused");

/** The chats whose archive fails outright. */
const refusedChats = new Set<string>();

const onArchived = vi.fn<() => void>();

afterEach(() => {
  cleanup();
  // Each case opens the task anew, with its own chats.
  disposeAllOpenEpicSessions();
  __setAgentActivityStateForTests({}, "local", null);
  onArchived.mockClear();
  forgetEndedSandboxes();
  requestedOwners.clear();
  chatHosts.clear();
  refusedChats.clear();
  listFailure = new Error("refused");
  toast.dismiss();
  useAuthStore.getState().setSignedOut();
  useAnchoredDraftStore.getState().clearDrafts();
  // A bot stays leaving until the task shows it archived, which this one never does.
  useBotLeavingStore.setState(useBotLeavingStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

/** Returns the task's tab the dialog is in. */
function mountDialog(working: ReadonlyArray<string>): string {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) =>
      DIRECTORY.find((entry) => entry.hostId === id) ?? null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "archive-bot-req",
      handlers: {
        "epic.listChatRecords": () => {
          throw listFailure;
        },
        "epic.setChatArchived": ({ chatId }) => {
          if (refusedChats.has(chatId)) throw new Error("refused");
          const ownerHostId = requestedOwners.get(chatId);
          return ownerHostId === undefined
            ? { updated: true, outcome: "applied" }
            : { updated: true, outcome: "requested", ownerHostId };
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "archive-bot-token",
    }),
  );
  spineRef.value = spine;
  const chats = CHATS.map((chat) => ({
    ...chat,
    hostId: chatHosts.get(chat.id) ?? chat.hostId,
  }));
  const epic = newEmptyEpicSession(TASK_ID, HOST_ID).handle;
  epic.store.setState({
    chats: {
      allIds: chats.map((chat) => chat.id),
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
    },
    tree: fixtureTreeSlice(
      CHATS.map((chat) => ({
        id: chat.id,
        parentId: chat.parentId,
        title: chat.title,
        type: "chat",
        createdAt: 0,
        updatedAt: 0,
      })),
    ),
    chatRecordListAuthoritative: true,
  });
  const viewTabId = useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
  const bot = CHATS[0];
  render(
    <QueryClientProvider client={queryClient}>
      <BotConnectorSettingsClientContext value={createRulesServer([]).client}>
        <EpicSessionContext value={epic}>
          <EpicSessionHostClientContext
            value={spine.createRequester(mockLocalHostEntry)}
          >
            <EpicViewTabContext value={viewTabId}>
              <ArchiveBotDialog
                epicId={TASK_ID}
                bot={bot}
                unasked={null}
                hostId={HOST_ID}
                onOpenChange={() => undefined}
                onArchived={onArchived}
                returnFocusTo={null}
                onFocusReturnComplete={undefined}
                onPresent={undefined}
              />
            </EpicViewTabContext>
          </EpicSessionHostClientContext>
        </EpicSessionContext>
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>,
  );
  act(() => {
    __setAgentActivityStateForTests(
      { [TASK_ID]: { working: [...working], turn: [] } },
      "local",
      null,
    );
  });
  return viewTabId;
}

/** Every toast on screen, as its kind, message and second line. */
function shownToasts(): ReadonlyArray<ReadonlyArray<unknown>> {
  return toast
    .getToasts()
    .map((shown) =>
      "title" in shown ? [shown.type, shown.title, shown.description] : [],
    );
}

async function confirmArchive(): Promise<void> {
  const button = screen.getByRole<HTMLButtonElement>("button", {
    name: "Archive",
  });
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
}

function workingRow(name: string): HTMLElement {
  const list = screen.getByTestId("archive-bot-working");
  const row = within(list).getByText(name).closest("li");
  if (row === null) throw new Error(`no working row for ${name}`);
  return row;
}

describe("<ArchiveBotDialog /> still-working rows", () => {
  it("keeps the spinner and draws the bot's mascot beside its name", () => {
    mountDialog([BOT_ID]);
    const row = workingRow("Release helper");
    expect(row.querySelector('[data-testid^="bot-mascot-"]')).not.toBeNull();
    expect(within(row).getByTestId(`bot-mascot-${BOT_ID}`)).not.toBeNull();
    expect(row.querySelector(".working-dots")).not.toBeNull();
  });

  it("draws a thread's mark and a worker's mark on their rows, each with its spinner", () => {
    mountDialog([BOT_ID, THREAD_ID, WORKER_ID]);
    const thread = workingRow("Changelog thread");
    expect(within(thread).getByTestId("thread-mark")).not.toBeNull();
    expect(thread.querySelector(".working-dots")).not.toBeNull();
    const worker = workingRow("Notes worker");
    expect(within(worker).getByTestId("worker-mark")).not.toBeNull();
    expect(worker.querySelector(".working-dots")).not.toBeNull();
    expect(
      within(workingRow("Release helper")).queryByTestId("thread-mark"),
    ).toBeNull();
  });
});

describe("<ArchiveBotDialog /> for a bot whose sandbox is destroyed", () => {
  it("drops a stale working mark once the end is read, and archives with nothing to stop", async () => {
    mountDialog([BOT_ID]);
    expect(workingRow("Release helper")).not.toBeNull();

    act(() =>
      recordEndedSandboxes([
        {
          hostId: HOST_ID,
          sandboxEnd: {
            state: "destroyed",
            destroyedAt: 1,
            cause: "verb",
            actor: "you",
            idleMinutes: null,
          },
        },
      ]),
    );

    expect(screen.queryByTestId("archive-bot-working")).toBeNull();
    await confirmArchive();

    await waitFor(() => expect(onArchived).toHaveBeenCalledOnce());
  });
});

describe("<ArchiveBotDialog /> over a chat with a comment half written on one of its cards", () => {
  const WORDS = { type: "doc", content: [{ type: "text", text: "half" }] };

  it.each([
    { answer: "Cancel", discard: false, left: ["tile-bot"] },
    { answer: "OK", discard: true, left: [] },
  ])(
    "asks before that chat's tile closes, and archives either way, on $answer",
    async ({ discard, left }) => {
      const tabId = mountDialog([]);
      for (const [instanceId, chatId] of [
        ["tile-bot", BOT_ID],
        ["tile-thread", THREAD_ID],
        ["tile-worker", WORKER_ID],
      ]) {
        useEpicCanvasStore.getState().openTileInTab(tabId, {
          id: chatId,
          instanceId,
          type: "chat",
          name: chatId,
          hostId: HOST_ID,
        });
      }
      useAnchoredDraftStore.getState().setDraft(TASK_ID, {
        draftId: "draft-1",
        tileId: "tile-bot",
        commentCardId: "tool-call-1",
        artifactId: "page-1",
        artifactType: "html",
        anchor: { kind: "artifact" },
        quotedText: "",
        rect: { x: 10, y: 10, width: 100, height: 20 },
        selection: null,
        retargeted: false,
        content: WORDS,
      });
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(discard);
      onTestFinished(() => confirm.mockRestore());

      await confirmArchive();
      await waitFor(() => expect(onArchived).toHaveBeenCalledOnce());

      expect(confirm).toHaveBeenCalledExactlyOnceWith(
        "Discard this comment draft? Unsaved text will be lost.",
      );
      expect(
        Object.keys(
          useEpicCanvasStore.getState().canvasByTabId[tabId]
            ?.tilesByInstanceId ?? {},
        ),
      ).toEqual(left);
      // A kept tile keeps its words; what a closed one held is gone with it.
      if (!discard)
        expect(
          useAnchoredDraftStore.getState().byEpicId[TASK_ID]?.content,
        ).toEqual(WORDS);
    },
  );
});

describe("<ArchiveBotDialog /> toast for what another host archived", () => {
  const OFFLINE = mockRemoteHostEntry;
  const OTHER_OFFLINE = mockInProcessHostEntry;

  it.each([
    {
      name: "says nothing when every computer archived its own",
      owners: [],
      toasts: [],
    },
    {
      name: "gives one line, naming no computer, when they are all gone",
      owners: [
        [WORKER_ID, "deleted-sandbox-1"],
        [THREAD_ID, "deleted-sandbox-2"],
        [BOT_ID, "deleted-sandbox-3"],
      ],
      toasts: ["Archived Release helper"],
    },
    {
      name: "names only the one that is offline and still exists",
      owners: [
        [WORKER_ID, "deleted-sandbox-1"],
        [THREAD_ID, OFFLINE.hostId],
        [BOT_ID, OFFLINE.hostId],
      ],
      toasts: [
        "Archived Release helper. Mock Remote Host will finish when it is back",
      ],
    },
    {
      name: "leaves out destroyed sandboxes that are still listed",
      owners: [
        [WORKER_ID, "listed-destroying"],
        [THREAD_ID, "listed-destroyed"],
        [BOT_ID, OFFLINE.hostId],
      ],
      toasts: [
        "Archived Release helper. Mock Remote Host will finish when it is back",
      ],
    },
    {
      name: "names two offline computers in the same line",
      owners: [
        [WORKER_ID, OFFLINE.hostId],
        [THREAD_ID, OTHER_OFFLINE.hostId],
      ],
      toasts: [
        "Archived Release helper. Mock Remote Host and Mock In-Process Host will finish when they are back",
      ],
    },
    {
      name: "counts more than two",
      owners: [
        [WORKER_ID, OFFLINE.hostId],
        [THREAD_ID, OTHER_OFFLINE.hostId],
        [BOT_ID, HOST_ID],
      ],
      toasts: [
        "Archived Release helper. 3 computers will finish when they are back",
      ],
    },
  ])("$name", async ({ owners, toasts }) => {
    for (const [chatId, ownerHostId] of owners)
      requestedOwners.set(chatId, ownerHostId);
    mountDialog([]);

    await confirmArchive();
    await waitFor(() => expect(onArchived).toHaveBeenCalledOnce());

    expect(shownToasts()).toEqual(
      toasts.map((message) => ["success", message, undefined]),
    );
  });

  /** The worker and the thread run on another live host, whose list can't be read back. */
  function unreadableOwners(): void {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "viewer", userName: "viewer", email: "viewer@example.com" },
        { userId: "viewer", username: "viewer" },
        [],
      );
    chatHosts.set(WORKER_ID, OFFLINE.hostId);
    chatHosts.set(THREAD_ID, OFFLINE.hostId);
  }

  const lostReply = {
    code: "RPC_ERROR",
    message: "answer lost",
    requestId: "list",
    method: "epic.listChatRecords",
    fatalDetails: null,
  } as const;

  it.each([
    { name: "the list was refused", failure: new Error("refused") },
    {
      name: "the reply was lost",
      failure: new HostTransportFailureError(lostReply),
    },
  ])(
    "tells the archive, a failed refresh and an offline computer in one toast when $name",
    async ({ failure }) => {
      unreadableOwners();
      listFailure = failure;
      requestedOwners.set(BOT_ID, OTHER_OFFLINE.hostId);
      mountDialog([]);

      await confirmArchive();
      await waitFor(() => expect(onArchived).toHaveBeenCalledOnce());

      expect(shownToasts()).toEqual([
        [
          "success",
          "Archived Release helper. Mock In-Process Host will finish when it is back",
          "Couldn't refresh its status.",
        ],
      ]);
    },
  );

  it("tells a failed refresh in the dialog, beside the one toast for the bot's own failure", async () => {
    unreadableOwners();
    refusedChats.add(BOT_ID);
    mountDialog([]);

    await confirmArchive();

    expect((await screen.findByTestId("archive-bot-failed")).textContent).toBe(
      "Couldn't archive Release helper. Couldn't refresh the status of the agents that were archived. Release helper stays. Try again.",
    );
    expect(shownToasts()).toEqual([
      ["error", "Couldn't archive agent.", undefined],
    ]);
    expect(onArchived).not.toHaveBeenCalled();
  });
});
