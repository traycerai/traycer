import { use, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ChatRecordSummaryV110 } from "@traycer/protocol/host/epic/chat-records";
import type { LiveGreetingView } from "../new-bot-conversation";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/epics" } }),
}));

vi.mock("@/lib/bots-in-tasks/start-thread", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/bots-in-tasks/start-thread")
  >()),
  isFreshBot: () => true,
}));

const TASK_ID = "task-new-bot-greeting";
const BOT_ID = "bot-new-bot-greeting";
const CHOICE = /Review the latest changes/;

type Mode = "live" | "fixed";

/** What the bot's empty chat draws for `live`, with the bot's greeting recorded as `mode`. */
async function mountEmptyChat(input: {
  readonly mode: Mode;
  readonly live: LiveGreetingView;
  /** `loading`: before the chat's snapshot, as `ChatSessionMessagesSurface` draws it. */
  readonly surface: "empty" | "loading";
}): Promise<{ readonly recordedMode: () => Mode | null }> {
  vi.resetModules();
  const [
    { mockLocalHostEntry },
    { newEmptyEpicSession },
    epicRegistry,
    { useEpicCanvasStore },
    { EpicViewTabContext },
    { CourierSkinContext },
    { CourierChatIdContext },
    conversation,
    intro,
    greetings,
  ] = await Promise.all([
    import("@traycer-clients/shared/host-client/mock/mock-host-directory"),
    import("@/stores/epics/open-epic/test-support/empty-epic-session"),
    import("@/lib/registries/epic-session-registry"),
    import("@/stores/epics/canvas/store"),
    import("@/components/epic-canvas/view-tab-context"),
    import("@/components/courier/courier-skin-context"),
    import("@/components/courier/courier-thread-context"),
    import("../new-bot-conversation"),
    import("../intro-conversation"),
    import("@/stores/task-bots/chat-greeting-store"),
  ]);
  const hostId = mockLocalHostEntry.hostId;
  const epic = newEmptyEpicSession(TASK_ID, hostId);
  const viewTabId = useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
  greetings.recordChatGreeting({
    chatId: BOT_ID,
    taskId: TASK_ID,
    script: "bot",
    mode: input.mode,
    at: Date.now(),
    opensInTabId: null,
  });
  const row: ChatRecordSummaryV110 = {
    chatId: BOT_ID,
    ownerUserId: "viewer",
    originHostId: hostId,
    title: "",
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
    publicId: null,
    chatKind: "bot",
  };
  const state = epic.store.getState();
  state.applyChatRecords([row], state.peekChatIngestSeq());

  function EmptyChat(): ReactNode {
    const greeting = conversation.useNewBotGreeting();
    return greeting === null ? null : (
      <intro.NewBotGreetingView greeting={greeting} />
    );
  }
  function LoadingChat(): ReactNode {
    const greeting = conversation.useLoadingNewBotGreeting(BOT_ID);
    return greeting === null ? null : (
      <intro.NewBotGreetingView greeting={greeting} />
    );
  }
  const queryClient = new QueryClient();
  await act(async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <epicRegistry.EpicSessionContext.Provider value={epic}>
          <EpicViewTabContext.Provider value={viewTabId}>
            <CourierSkinContext value={true}>
              <CourierChatIdContext value={BOT_ID}>
                <conversation.LiveGreetingContext value={input.live}>
                  {input.surface === "loading" ? (
                    <LoadingChat />
                  ) : (
                    <EmptyChat />
                  )}
                </conversation.LiveGreetingContext>
              </CourierChatIdContext>
            </CourierSkinContext>
          </EpicViewTabContext.Provider>
        </epicRegistry.EpicSessionContext.Provider>
      </QueryClientProvider>,
    );
    await vi.advanceTimersByTimeAsync(0);
  });
  return {
    recordedMode: () => greetings.readChatGreeting(BOT_ID)?.mode ?? null,
  };
}

const IDLE_ABSENT: LiveGreetingView = { state: "absent", working: false };

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});

describe("a new bot's empty chat", () => {
  it("draws only the mascot while its live greeting is working", async () => {
    await mountEmptyChat({
      mode: "live",
      live: { state: "working", working: true },
      surface: "empty",
    });

    expect(screen.getByTestId("new-bot-waiting")).toBeTruthy();
    expect(screen.queryByTestId("new-bot-intro")).toBeNull();
    expect(screen.queryByRole("button", { name: CHOICE })).toBeNull();
  });

  it("draws the fixed intro with its choices once the live greeting ended with nothing, and leaves the record as the transcript's to override", async () => {
    const chat = await mountEmptyChat({
      mode: "live",
      live: { state: "ended", working: false },
      surface: "empty",
    });

    expect(screen.queryByTestId("new-bot-waiting")).toBeNull();
    expect(screen.getByRole("button", { name: CHOICE })).toBeTruthy();
    expect(chat.recordedMode()).toBe("live");
  });

  it("draws the mascot, not the intro, for a retried create whose record says fixed while the transcript holds the greeting row and its turn runs", async () => {
    await mountEmptyChat({
      mode: "fixed",
      live: { state: "working", working: true },
      surface: "empty",
    });

    expect(screen.getByTestId("new-bot-waiting")).toBeTruthy();
    expect(screen.queryByTestId("new-bot-intro")).toBeNull();
    expect(screen.queryByRole("button", { name: CHOICE })).toBeNull();
  });

  it("draws the mascot for a chat with no greeting turn while a turn runs", async () => {
    await mountEmptyChat({
      mode: "fixed",
      live: { state: "absent", working: true },
      surface: "empty",
    });

    expect(screen.getByTestId("new-bot-waiting")).toBeTruthy();
    expect(screen.queryByRole("button", { name: CHOICE })).toBeNull();
  });

  it("draws the fixed intro for an idle chat whose greeting is fixed", async () => {
    await mountEmptyChat({
      mode: "fixed",
      live: IDLE_ABSENT,
      surface: "empty",
    });

    expect(screen.queryByTestId("new-bot-waiting")).toBeNull();
    expect(screen.getByRole("button", { name: CHOICE })).toBeTruthy();
  });
});

describe("a new bot before its chat's snapshot", () => {
  it("draws the mascot for a live greeting", async () => {
    await mountEmptyChat({
      mode: "live",
      live: IDLE_ABSENT,
      surface: "loading",
    });

    expect(screen.getByTestId("new-bot-waiting")).toBeTruthy();
    expect(screen.queryByRole("button", { name: CHOICE })).toBeNull();
  });

  it("draws the intro for a fixed greeting", async () => {
    await mountEmptyChat({
      mode: "fixed",
      live: IDLE_ABSENT,
      surface: "loading",
    });

    expect(screen.queryByTestId("new-bot-waiting")).toBeNull();
    expect(screen.getByRole("button", { name: CHOICE })).toBeTruthy();
  });
});

describe("the greeting above a bot's first message", () => {
  it.each([
    ["live", false],
    ["fixed", true],
  ] as const)(
    "a %s greeting draws the fixed bubble: %s",
    async (mode, drawn) => {
      vi.resetModules();
      const [{ ChatTimelineHeaderContext }, { ChatGreetingHeader }, greetings] =
        await Promise.all([
          import("@/components/chat/chat-timeline-header-context"),
          import("../intro-conversation"),
          import("@/stores/task-bots/chat-greeting-store"),
        ]);
      greetings.recordChatGreeting({
        chatId: BOT_ID,
        taskId: TASK_ID,
        script: "bot",
        mode,
        at: Date.now(),
        opensInTabId: null,
      });
      function Timeline(): ReactNode {
        return <div data-testid="header">{use(ChatTimelineHeaderContext)}</div>;
      }

      render(
        <ChatGreetingHeader chatId={BOT_ID} hasMessages={true}>
          <Timeline />
        </ChatGreetingHeader>,
      );

      expect(screen.queryByTestId("chat-greeting-intro") !== null).toBe(drawn);
    },
  );
});
