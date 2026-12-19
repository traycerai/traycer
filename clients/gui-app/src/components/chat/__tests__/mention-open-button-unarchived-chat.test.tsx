/**
 * A sent message's @-mention of a chat the open task does not hold, while the
 * task lists only its unarchived chats, through the real chip, the real
 * reader of chats by id and the real task-panel and canvas opens. Only the
 * edges are stood in for: the host's replies and the router's navigation.
 */
import type { ReactNode } from "react";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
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
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  attachChatLookupTransport,
  chatLookupVerdict,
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
  host = createLookupHost(13, LOOKUP_VIEWER);
  detach = attachChatLookupTransport(session.store, host.transport);
  __getOpenEpicRegistryForTests().acquire(TASK, () => session);
  tabId = useEpicCanvasStore.getState().openEpicTab(TASK, "Task");
  useEpicCanvasStore.getState().openBotsPaneTileInTab(tabId, BOT);
  toastError = vi.spyOn(toast, "error");
});

afterEach(() => {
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

/** The host answers each id with an archived chat of `ownerUserId`, a worker of the bot. */
function serveArchivedChat(ownerUserId: string): void {
  host.answer = (ids): LookupReply => ({
    kind: "rows",
    chats: ids.map((id) =>
      lookupRow(id, {
        ownerUserId,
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

describe("a sent mention of a chat the open task does not hold, while it lists only unarchived chats", () => {
  it("reads the person's own archived chat by id on a click, and opens it", async () => {
    serveArchivedChat(LOOKUP_VIEWER);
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

  it("reads an archived chat of a teammate by id on a click, and opens it as the list names it", async () => {
    serveArchivedChat("teammate");
    const chip = await drawn("chat-teammate");

    await userEvent.click(chip);

    await expect
      .poll(() => paneLayout(canvas()))
      .toEqual([
        { role: "bots", tabs: ["bot"] },
        { role: "threads", tabs: ["chat-teammate"] },
      ]);
    expect(host.requests).toEqual([["chat-teammate"]]);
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
    "says a chat can't be opened yet once its read found %s, and opens nothing",
    async (_name, answer) => {
      host.answer = answer;
      const chip = await drawn("chat-unreadable");
      await userEvent.click(chip);
      await expect
        .poll(() => chatLookupVerdict(session.store, "chat-unreadable"))
        .not.toBe("unknown");

      await userEvent.click(chip);

      expect(toastError).toHaveBeenCalledExactlyOnceWith(NOT_YET);
      expect(paneLayout(canvas())).toEqual([{ role: "bots", tabs: ["bot"] }]);
      expect(host.requests).toEqual([["chat-unreadable"]]);
    },
  );
});
