import {
  AGENT_ID,
  BOT_ID,
  EPIC_ID,
  HOST_ID,
  OWNER_ID,
  client,
  panel,
  queryClient,
  requests,
  searchInput,
  tabId,
} from "./task-panel-bots-search-fixture";
import { useState, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  registerInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  requestPanelChatReveal,
  useSidebarNodeRevealStore,
} from "@/stores/epics/sidebar-node-reveal-store";
import { chatsAheadOf } from "@/stores/epics/open-epic/chats-ahead";
import {
  chatRowAhead,
  listedChatRecord,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { TaskAttentionScope } from "../task-attention-scope";
import { TaskBotsSearchDraftScope } from "../task-bots-search-draft-scope";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { useOpenTaskBots } from "../use-task-bots";

/** The Bots panel of `epicId`, listing what the task holds so far. */
function Panel(props: { readonly epicId: string }): ReactNode {
  const bots = useOpenTaskBots(props.epicId);
  return (
    <TaskPanelBotsTab
      epicId={props.epicId}
      tabId={tabId}
      sessionHostId={panel.sessionHostId}
      bots={bots}
      frontBotId={null}
    />
  );
}

/** A child of the column whose state lives only as long as it stays mounted. */
function ClickCounter(): ReactNode {
  const [clicks, setClicks] = useState(0);
  return (
    <button type="button" onClick={() => setClicks(clicks + 1)}>
      Clicks: {clicks}
    </button>
  );
}

/**
 * The task's column with its Bots panel, a click counter or nothing shown,
 * before its session is open and after. The attention scope is keyed by task,
 * as both of its hosts key it.
 */
function Column(props: {
  readonly epicId: string;
  readonly session: "opening" | "open";
  readonly panel: "bots" | "counter" | "other";
}): ReactNode {
  const open = props.session === "open";
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <EpicSessionContext.Provider
          value={open ? __getOpenEpicRegistryForTests().peek(EPIC_ID) : null}
        >
          <EpicSessionHostClientContext.Provider value={open ? client : null}>
            <EpicViewTabContext.Provider value={tabId}>
              <TaskBotsSearchDraftScope>
                <TaskAttentionScope
                  key={props.epicId}
                  epicId={props.epicId}
                  tabId={tabId}
                >
                  {props.panel === "bots" ? (
                    <Panel epicId={props.epicId} />
                  ) : null}
                  {props.panel === "counter" ? <ClickCounter /> : null}
                </TaskAttentionScope>
              </TaskBotsSearchDraftScope>
            </EpicViewTabContext.Provider>
          </EpicSessionHostClientContext.Provider>
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: OWNER_ID, userName: "Owner", email: "owner@example.invalid" },
      { userId: OWNER_ID, username: "Owner" },
      [],
    );
  registerInitialChatHandoff({
    hostId: HOST_ID,
    userId: OWNER_ID,
    epicId: EPIC_ID,
    chatId: BOT_ID,
    content: { type: "doc", content: [] },
    settings: PICKED_SETTINGS,
    worktreeIntent: null,
    placement: null,
    opensNewTask: true,
    messageId: "search-before-session-message",
    clientActionId: "search-before-session-action",
    createdAt: 1,
  });
});

afterEach(() => {
  useInitialChatHandoffStore.setState(
    useInitialChatHandoffStore.getInitialState(),
    true,
  );
  useSidebarNodeRevealStore.setState(
    useSidebarNodeRevealStore.getInitialState(),
    true,
  );
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("Bots search in a new task whose session is not open yet", () => {
  it("takes what is typed and says nothing matches it", async () => {
    const user = userEvent.setup();
    render(<Column epicId={EPIC_ID} session="opening" panel="bots" />);

    await user.type(searchInput(), "needle");

    expect(searchInput().value).toBe("needle");
    expect(
      screen.getByTestId("task-panel-bots-search-empty").textContent,
    ).toContain("No bots or threads match your search.");
    expect(requests).toEqual([]);
  });

  it("keeps the text when the session opens and searches the open task for it", async () => {
    const user = userEvent.setup();
    const view = render(
      <Column epicId={EPIC_ID} session="opening" panel="bots" />,
    );
    await user.type(searchInput(), "needle");

    view.rerender(<Column epicId={EPIC_ID} session="open" panel="bots" />);

    expect(searchInput().value).toBe("needle");
    expect(screen.getByRole("button", { name: /Needle helper/ })).toBeTruthy();
    await waitFor(() => {
      expect(requests.map((request) => request.query)).toEqual(["needle"]);
    });
  });

  it("does not bring back text cleared before the session opened", async () => {
    const user = userEvent.setup();
    const view = render(
      <Column epicId={EPIC_ID} session="opening" panel="bots" />,
    );
    await user.type(searchInput(), "needle");
    await user.keyboard("{Escape}");

    view.rerender(<Column epicId={EPIC_ID} session="open" panel="bots" />);

    expect(searchInput().value).toBe("");
  });

  it.each(["opening", "open"] as const)(
    "shows a revealed bot in the list after the person left the panel, its session %s",
    async (session) => {
      const user = userEvent.setup();
      const view = render(
        <Column epicId={EPIC_ID} session="opening" panel="bots" />,
      );
      await user.type(searchInput(), "zzz");
      view.rerender(
        <Column epicId={EPIC_ID} session="opening" panel="other" />,
      );
      view.rerender(
        <Column epicId={EPIC_ID} session={session} panel="other" />,
      );
      act(() => requestPanelChatReveal(tabId, BOT_ID));

      view.rerender(<Column epicId={EPIC_ID} session={session} panel="bots" />);

      expect(searchInput().value).toBe("");
      expect(screen.getByTestId("task-panel-bot-row")).toBeTruthy();
    },
  );

  it("shows another task's search empty", async () => {
    const user = userEvent.setup();
    const view = render(
      <Column epicId={EPIC_ID} session="opening" panel="bots" />,
    );
    await user.type(searchInput(), "needle");

    view.rerender(<Column epicId="another-task" session="open" panel="bots" />);

    expect(searchInput().value).toBe("");
  });

  it("starts empty when the task is opened again", async () => {
    const user = userEvent.setup();
    const view = render(
      <Column epicId={EPIC_ID} session="opening" panel="bots" />,
    );
    await user.type(searchInput(), "needle");
    view.rerender(<Column epicId={EPIC_ID} session="open" panel="bots" />);
    expect(searchInput().value).toBe("needle");
    view.unmount();

    render(<Column epicId={EPIC_ID} session="open" panel="bots" />);

    expect(searchInput().value).toBe("");
  });
});

it("searches a worker delta only when the task has its bot, even if the list drew it early", async () => {
  const user = userEvent.setup();
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (!handle) throw new Error("The task is not open");
  const { chats } = handle.store.getState();
  const bot = chatRowAhead(
    listedChatRecord({
      chatId: BOT_ID,
      title: "Early helper",
      parentChatId: null,
      ownerUserId: OWNER_ID,
      originHostId: HOST_ID,
      docResident: false,
    }),
    {},
  );
  const ahead = chatsAheadOf([bot], true, OWNER_ID);
  if (!ahead) throw new Error("Expected the owner's chats");
  handle.store.setState({
    aloneInTask: true,
    chatsAhead: [ahead],
    chatRecordListAuthoritative: false,
    chats: { allIds: [AGENT_ID], byId: { [AGENT_ID]: chats.byId[AGENT_ID] } },
  });
  useTaskPanelStore.getState().setShowWorkers(tabId, true);
  render(<Column epicId={EPIC_ID} session="open" panel="bots" />);
  await user.type(searchInput(), "Omega");
  expect(
    await screen.findByTestId("task-panel-bots-search-empty"),
  ).toBeTruthy();
  act(() =>
    handle.store.setState({
      chats,
      chatsAhead: null,
      chatRecordListAuthoritative: true,
    }),
  );
  expect(
    await screen.findByRole("button", {
      name: /Worker of Needle helper:\s*Omega runner/,
    }),
  ).toBeTruthy();
});

describe("A new task's column when its session opens", () => {
  it("keeps what the attention scope holds mounted, with its state", async () => {
    const user = userEvent.setup();
    const view = render(
      <Column epicId={EPIC_ID} session="opening" panel="counter" />,
    );
    const counter = screen.getByRole("button", { name: "Clicks: 0" });
    await user.click(counter);

    view.rerender(<Column epicId={EPIC_ID} session="open" panel="counter" />);

    expect(screen.getByRole("button", { name: /^Clicks:/ })).toBe(counter);
    expect(counter.textContent).toBe("Clicks: 1");
  });
});
