/**
 * A sent message's @-mention of a chat the open task does not hold, while the
 * task lists only its unarchived chats, through the real chip, the real
 * reader of chats by id and the real task-panel and canvas opens. Only the
 * edges are stood in for: the host's replies and the router's navigation.
 */
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type MockInstance,
} from "vitest";
import { toast } from "sonner";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  mentionAttachmentFromAttrs,
  type MentionAttachment,
} from "@traycer/protocol/common/composer-mention-attrs";
import { ChatUserMessageContent } from "@/components/chat/chat-user-message-content";
import { lookupAnswer } from "@/components/chat/__tests__/agent-reference-chip-support";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import { createMemoryHistory } from "@tanstack/react-router";
import { observeNestedFocusTraversals } from "@/lib/nested-focus-history-traversal";
import {
  forgetExplicitNestedFocusIntents,
  markExplicitNestedFocusIntent,
} from "@/lib/nested-focus-navigation-intent";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  attachChatLookupTransport,
  CHAT_READ_WAIT_MS,
  chatLookupVerdict,
  ensureChatsHeld,
} from "@/lib/chats/ensure-chats-held";
import {
  allAbsent,
  createLookupHost,
  LOOKUP_VIEWER,
  lookupFailure,
  lookupRow,
  openLookupSession,
  signInLookupViewer,
  type LookupHost,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { paneLayout } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useTaskLossRegister } from "@/stores/epics/task-loss-register-store";

const mocks = vi.hoisted(() => {
  const request =
    vi.fn<(method: string, params: unknown) => Promise<unknown>>();
  return {
    request,
    client: {
      getActiveHostId: () => "host-test",
      getRequestContextUserId: () => "user-test",
      onChange: () => () => undefined,
      request,
      requestWithSignal: request,
    },
  };
});

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useOptionalHostClient: () => mocks.client,
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-reactive-host-readiness")
  >()),
  useReactiveHostReadiness: () => ({
    hostId: "host-test",
    isReady: true,
    hasRpcEndpoint: true,
    canExecute: true,
    requestContextUserId: "user-test",
  }),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useRouter: () => ({ state: { location: { pathname: "/somewhere" } } }),
}));

/** The task `openLookupSession` opens. */
const TASK = "epic-lookups";
const GONE = "This chat is no longer in the task";
const NOT_YET = "This chat can't be opened yet";
const BOT: EpicNodeRef = {
  id: "bot",
  instanceId: "inst-bot",
  type: "chat",
  name: "Bot",
  hostId: "host-1",
};
const OTHER_BOT = "other-bot";

let queryClient: QueryClient;
let toastError: MockInstance<typeof toast.error>;
let session: OpenedStoreForTest;
let host: LookupHost;
let detach: () => void;
let tabId: string;

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  mocks.request.mockImplementation((method, params) =>
    method === "epic.getTaskContexts"
      ? Promise.resolve(lookupAnswer({ [TASK]: "Open task" }, params))
      : Promise.reject(new Error(`unexpected method: ${method}`)),
  );
  useTaskLossRegister.setState({ byUserId: {} });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  signInLookupViewer(LOOKUP_VIEWER);
  session = openLookupSession();
  session.store.setState({ chatRecordListAuthoritative: true });
  session.store
    .getState()
    .applyChatRecords([lookupRow(BOT.id, { chatKind: "bot" })], null);
  host = createLookupHost(17, LOOKUP_VIEWER);
  detach = attachChatLookupTransport(session.store, host.transport);
  __getOpenEpicRegistryForTests().acquire(TASK, () => session);
  tabId = useEpicCanvasStore.getState().openEpicTab(TASK, "Task");
  useEpicCanvasStore.getState().openBotsPaneTileInTab(tabId, BOT);
  toastError = vi.spyOn(toast, "error");
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __getOpenEpicRegistryForTests().disposeAll();
  detach();
  session.dispose();
  host.queryClient.clear();
  resetNegotiatedManifests();
  vi.clearAllMocks();
  mocks.request.mockReset();
  toastError.mockRestore();
  useAuthStore.getState().setSignedOut();
});

function chatMention(chatId: string): MentionAttachment {
  const mention = mentionAttachmentFromAttrs({
    contextType: "chat",
    epicId: TASK,
    id: chatId,
    chatId,
    label: "Mention label",
    description: "Mention label",
  });
  if (mention === null) throw new Error("not a mention");
  return mention;
}

function Surroundings(props: { readonly children: ReactNode }): ReactNode {
  return (
    <EpicSessionContext.Provider value={session}>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>{props.children}</TooltipProvider>
      </QueryClientProvider>
    </EpicSessionContext.Provider>
  );
}

/** Draws the message mentioning `chatId` and waits for its chip. */
async function drawn(chatId: string): Promise<HTMLElement> {
  const mention = chatMention(chatId);
  render(
    <Surroundings>
      <ChatUserMessageContent
        content={`See @${mention.path} now`}
        attachments={[mention]}
        openMentions
      />
    </Surroundings>,
  );
  await waitFor(() => {
    expect(
      document.querySelector("[data-composer-chip='mention']"),
    ).not.toBeNull();
  });
  const chip = document.querySelector<HTMLElement>(
    "[data-composer-chip='mention']",
  );
  if (chip === null) throw new Error("no mention chip");
  return chip;
}

function canvas() {
  const found = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (found === undefined) throw new Error(`expected a canvas for ${tabId}`);
  return found;
}

/** The host answers each id with an archived chat of `ownerUserId`, a worker of the bot, as `origin` says whose list it is of. */
function serveArchivedChat(
  ownerUserId: string,
  origin: "own" | "foreign",
): void {
  host.answer = (ids): LookupReply => ({
    kind: "rows",
    chats: ids.map((id) =>
      lookupRow(id, {
        ownerUserId,
        origin,
        chatKind: "agent",
        parentChatId: BOT.id,
        archived: true,
        archivedAt: 5,
      }),
    ),
    absent: [],
    notChat: [],
  });
}

/** The tile of `chatId` on the task's canvas, if one is open. */
function tileOf(chatId: string) {
  return Object.values(canvas().tilesByInstanceId).find(
    (ref) => ref?.id === chatId,
  );
}

/** The task holds the chat as another bot of the person's, so a tile can open beside the first. */
function holdOtherBot(): void {
  session.store
    .getState()
    .applyChatRecords([lookupRow(OTHER_BOT, { chatKind: "bot" })], null);
}

describe("a sent mention of a chat the open task does not hold, while it lists only unarchived chats", () => {
  it("reads the person's own archived chat by id on a click, and opens it", async () => {
    serveArchivedChat(LOOKUP_VIEWER, "own");
    const chip = await drawn("chat-archived");

    await userEvent.click(chip);

    await expect
      .poll(() => paneLayout(canvas()))
      .toEqual([
        { role: "bots", tabs: ["bot"] },
        { role: "threads", tabs: ["chat-archived"] },
      ]);
    expect(host.requests).toEqual([["chat-archived"]]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("reads an archived chat of a teammate by id on a click, lists it as the list names it, and opens its published copy", async () => {
    serveArchivedChat("teammate", "foreign");
    const chip = await drawn("chat-teammate");

    await userEvent.click(chip);

    await expect
      .poll(() => paneLayout(canvas()))
      .toEqual([
        { role: "bots", tabs: ["bot"] },
        { role: "threads", tabs: ["chat-teammate"] },
      ]);
    expect(tileOf("chat-teammate")).toBeDefined();
    expect(chatLookupVerdict(session.store, "chat-teammate")).toBe("held");
    expect(host.requests).toEqual([["chat-teammate"]]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("opens an archived bot of the person's own as its bot tab, whichever of the list and the projection holds it first", async () => {
    host.answer = (ids): LookupReply => ({
      kind: "rows",
      chats: ids.map((id) =>
        lookupRow(id, { chatKind: "bot", archived: true, archivedAt: 5 }),
      ),
      absent: [],
      notChat: [],
    });
    const chip = await drawn("chat-archived-bot");

    await userEvent.click(chip);

    await expect
      .poll(() => paneLayout(canvas()))
      .toEqual([{ role: "bots", tabs: ["bot", "chat-archived-bot"] }]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("says a chat the host answered it has no row of is gone, and opens nothing", async () => {
    host.answer = allAbsent;
    session.store.setState({ absentIds: new Set(["chat-gone"]) });
    const chip = await drawn("chat-gone");

    await userEvent.click(chip);

    expect(toastError).toHaveBeenCalledExactlyOnceWith(GONE);
    expect(paneLayout(canvas())).toEqual([{ role: "bots", tabs: ["bot"] }]);
    expect(host.requests).toEqual([]);
  });

  it("says a chat the host answered it has no row of is gone, at once, and opens nothing when its row lands later", async () => {
    host.answer = allAbsent;
    const chip = await drawn("chat-vanished");

    await userEvent.click(chip);

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledExactlyOnceWith(GONE);
    });
    session.store
      .getState()
      .applyChatRecords(
        [lookupRow("chat-vanished", { chatKind: "bot" })],
        null,
      );
    await expect
      .poll(() =>
        Object.hasOwn(session.store.getState().chats.byId, "chat-vanished"),
      )
      .toBe(true);

    expect(toastError).toHaveBeenCalledTimes(1);
    expect(paneLayout(canvas())).toEqual([{ role: "bots", tabs: ["bot"] }]);
  });

  it.each([
    [
      "an id that names no chat",
      (ids: readonly string[]): LookupReply => ({
        kind: "rows",
        chats: [],
        absent: [],
        notChat: [...ids],
      }),
    ],
    [
      "a read the host refuses",
      (): LookupReply => {
        throw lookupFailure("FORBIDDEN");
      },
    ],
  ] as const)(
    "says a chat can't be opened yet, on the same click, once its read found %s, and opens nothing",
    async (_name, answer) => {
      host.answer = answer;
      const chip = await drawn("chat-unreadable");

      await userEvent.click(chip);

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledExactlyOnceWith(NOT_YET);
      });
      expect(paneLayout(canvas())).toEqual([{ role: "bots", tabs: ["bot"] }]);
      expect(host.requests).toEqual([["chat-unreadable"]]);
    },
  );

  it("says a chat can't be opened yet when no read answers within the wait, and not before", async () => {
    host.answer = () => new Promise<LookupReply>(() => undefined);
    const chip = await drawn("chat-silent");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    fireEvent.click(chip);
    await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS - 1);
    expect(toastError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(toastError).toHaveBeenCalledExactlyOnceWith(NOT_YET);
    expect(paneLayout(canvas())).toEqual([{ role: "bots", tabs: ["bot"] }]);
  });

  it("opens nothing, and says nothing, when the person focuses another tile before the read answers", async () => {
    holdOtherBot();
    const gate = Promise.withResolvers<LookupReply>();
    host.answer = () => gate.promise;
    const chip = await drawn("chat-archived");
    await userEvent.click(chip);
    await expect.poll(() => host.requests).toEqual([["chat-archived"]]);

    useEpicCanvasStore.getState().openBotsPaneTileInTab(tabId, {
      ...BOT,
      id: OTHER_BOT,
      instanceId: "inst-other",
    });
    gate.resolve({
      kind: "rows",
      chats: [
        lookupRow("chat-archived", {
          chatKind: "agent",
          parentChatId: BOT.id,
          archived: true,
          archivedAt: 5,
        }),
      ],
      absent: [],
      notChat: [],
    });
    await expect
      .poll(() =>
        Object.hasOwn(session.store.getState().chats.byId, "chat-archived"),
      )
      .toBe(true);

    expect(tileOf("chat-archived")).toBeUndefined();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("opens nothing, and says nothing, when another chat of the task opens on the focus it already has before the read answers", async () => {
    const gate = Promise.withResolvers<LookupReply>();
    host.answer = () => gate.promise;
    const chip = await drawn("chat-archived");
    await userEvent.click(chip);
    await expect.poll(() => host.requests).toEqual([["chat-archived"]]);

    expect(openTaskChat(TASK, BOT.id, null)).toBe(true);
    gate.resolve({
      kind: "rows",
      chats: [
        lookupRow("chat-archived", {
          chatKind: "agent",
          parentChatId: BOT.id,
          archived: true,
          archivedAt: 5,
        }),
      ],
      absent: [],
      notChat: [],
    });
    await expect
      .poll(() =>
        Object.hasOwn(session.store.getState().chats.byId, "chat-archived"),
      )
      .toBe(true);

    expect(tileOf("chat-archived")).toBeUndefined();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("opens an archived bot of the environment's owner, a team task's own chat, as its bot tab", async () => {
    host.answer = (ids): LookupReply => ({
      kind: "rows",
      chats: ids.map((id) =>
        lookupRow(id, {
          ownerUserId: "environment-owner",
          origin: "own",
          chatKind: "bot",
          archived: true,
          archivedAt: 5,
        }),
      ),
      absent: [],
      notChat: [],
    });
    const chip = await drawn("chat-team-bot");

    await userEvent.click(chip);

    await expect
      .poll(() => paneLayout(canvas()))
      .toEqual([{ role: "bots", tabs: ["bot", "chat-team-bot"] }]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it.each([
    ["absent", allAbsent, GONE],
    [
      "not a chat",
      (ids: readonly string[]): LookupReply => ({
        kind: "rows",
        chats: [],
        absent: [],
        notChat: [...ids],
      }),
      NOT_YET,
    ],
  ] as const)(
    "says what a newer read found of a teammate's chat, and opens no stale copy of it, once the read answers it %s",
    async (_name, newer, notice) => {
      host.answer = (ids): LookupReply => ({
        kind: "rows",
        chats: ids.map((id) =>
          lookupRow(id, {
            ownerUserId: "teammate",
            origin: "foreign",
            chatKind: "agent",
            parentChatId: BOT.id,
            archived: true,
          }),
        ),
        absent: [],
        notChat: [],
      });
      ensureChatsHeld(session.store, ["chat-teammate"]);
      await expect
        .poll(() => chatLookupVerdict(session.store, "chat-teammate"))
        .toBe("held");
      session.store.setState({
        chatRecordSnapshotSequence:
          session.store.getState().chatRecordSnapshotSequence + 1,
      });
      host.answer = newer;
      ensureChatsHeld(session.store, ["chat-teammate"]);
      await expect
        .poll(() => chatLookupVerdict(session.store, "chat-teammate"))
        .not.toBe("held");
      const chip = await drawn("chat-teammate");

      await userEvent.click(chip);

      expect(toastError).toHaveBeenCalledExactlyOnceWith(notice);
      expect(tileOf("chat-teammate")).toBeUndefined();
      expect(host.requests).toEqual([["chat-teammate"], ["chat-teammate"]]);
    },
  );

  it("opens nothing, and says nothing, when the person chooses the tile already focused before the read answers", async () => {
    const gate = Promise.withResolvers<LookupReply>();
    host.answer = () => gate.promise;
    const chip = await drawn("chat-archived");
    await userEvent.click(chip);
    await expect.poll(() => host.requests).toEqual([["chat-archived"]]);

    markExplicitNestedFocusIntent(TASK, tabId);
    gate.resolve({
      kind: "rows",
      chats: [
        lookupRow("chat-archived", {
          chatKind: "agent",
          parentChatId: BOT.id,
          archived: true,
          archivedAt: 5,
        }),
      ],
      absent: [],
      notChat: [],
    });
    await expect
      .poll(() =>
        Object.hasOwn(session.store.getState().chats.byId, "chat-archived"),
      )
      .toBe(true);

    expect(tileOf("chat-archived")).toBeUndefined();
    expect(toastError).not.toHaveBeenCalled();
  });

  /** Back, through a real history observer, from a later focus request of the tab to an earlier bare one. */
  function observedBackToEarlierRequest(): void {
    const history = createMemoryHistory({
      initialEntries: [
        `/epics/${TASK}/${tabId}?focusArtifactId=artifact-earlier&focusedAt=1`,
        `/epics/${TASK}/${tabId}?focusArtifactId=artifact-later&focusedAt=2`,
      ],
      initialIndex: 1,
    });
    onTestFinished(observeNestedFocusTraversals(history));
    history.back();
  }

  it("opens nothing, and says nothing, when Back returns to an earlier focus request of the tab before the read answers", async () => {
    const gate = Promise.withResolvers<LookupReply>();
    host.answer = () => gate.promise;
    const chip = await drawn("chat-archived");
    await userEvent.click(chip);
    await expect.poll(() => host.requests).toEqual([["chat-archived"]]);

    observedBackToEarlierRequest();
    gate.resolve({
      kind: "rows",
      chats: [
        lookupRow("chat-archived", {
          chatKind: "agent",
          parentChatId: BOT.id,
          archived: true,
          archivedAt: 5,
        }),
      ],
      absent: [],
      notChat: [],
    });
    await expect
      .poll(() =>
        Object.hasOwn(session.store.getState().chats.byId, "chat-archived"),
      )
      .toBe(true);

    expect(tileOf("chat-archived")).toBeUndefined();
    expect(toastError).not.toHaveBeenCalled();
  });

  it.each([
    [
      "pick",
      () => {
        markExplicitNestedFocusIntent(TASK, tabId);
      },
    ],
    ["return to a request", observedBackToEarlierRequest],
  ] as const)(
    "still opens once read when the tab's earlier %s is forgotten while the read is out",
    async (_name, stamp) => {
      const gate = Promise.withResolvers<LookupReply>();
      host.answer = () => gate.promise;
      const chip = await drawn("chat-archived-bot");
      stamp();
      await userEvent.click(chip);
      await expect.poll(() => host.requests).toEqual([["chat-archived-bot"]]);

      forgetExplicitNestedFocusIntents(TASK, tabId);
      gate.resolve({
        kind: "rows",
        chats: [
          lookupRow("chat-archived-bot", {
            chatKind: "bot",
            archived: true,
            archivedAt: 5,
          }),
        ],
        absent: [],
        notChat: [],
      });

      await expect
        .poll(() => paneLayout(canvas()))
        .toEqual([{ role: "bots", tabs: ["bot", "chat-archived-bot"] }]);
      expect(toastError).not.toHaveBeenCalled();
    },
  );

  it("says nothing at the wait once the person chose the focused tile again while the read was out", async () => {
    host.answer = () => new Promise<LookupReply>(() => undefined);
    const chip = await drawn("chat-silent");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    fireEvent.click(chip);
    markExplicitNestedFocusIntent(TASK, tabId);
    await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS + 1);

    expect(toastError).not.toHaveBeenCalled();
    expect(paneLayout(canvas())).toEqual([{ role: "bots", tabs: ["bot"] }]);
  });
});
