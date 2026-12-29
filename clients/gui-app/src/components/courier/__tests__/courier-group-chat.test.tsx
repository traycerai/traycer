import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import type { ReactNode } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { connectionNoteId } from "@traycer/protocol/persistence/epic/connection-note-id";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type { ChatRequestSettlement } from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  ExternalMessageEvent,
  ExternalMessagePlace,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import { OutsideActivityView } from "@/components/courier/outside-activity-view";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { ActivityGroupOpenStoreProvider } from "@/stores/chats/activity-group-open-store";
import { makeOutsideActivityTileRef } from "@/stores/epics/canvas/tile-schema/outside-activity-tile";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  asListed,
  drawRun,
  outsideRow,
  priya,
} from "./courier-outside-folds-support";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import {
  useChatMessageActions,
  type ChatMessageActionsInput,
} from "@/components/epic-canvas/renderers/use-chat-message-actions";
import { fakeChatActions } from "@/components/epic-canvas/renderers/__tests__/use-chat-message-actions-fixtures";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BOT,
  EPIC_ID,
  HOST,
  type SceneProps,
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  scene,
  settle,
  userRow,
  type Mounted,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { requestAnswerMessageId } from "@/components/chat/segments/use-request-session";
import { buildReplyQuoteIndex } from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import {
  settlement,
  stampOf,
} from "@/stores/chats/__tests__/request-test-support";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { renderedMessagesDisplayContext } from "@/lib/chat/sender-display";
import type { PersonIdentity } from "@/lib/identity/person-identity";
import {
  useRenderedMessages,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCourierGroupChatStore } from "@/stores/courier/courier-group-chat-store";
import {
  readCourierReply,
  clearCourierReply,
} from "@/stores/courier/courier-reply-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { supplyWithNoComputer } from "@/lib/composer/__tests__/supply-files-fixtures";

// The message actions' hook reads the tab's host client, which these chats do
// not have.
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));

/**
 * A bot's chat in the bubbles view, through the real list: who each row
 * shows, and what replying to another person's bubble names.
 */

const VIEWER_ID = "user-viewer";

function teammateRow(index: number, content: string, at: number): ChatMessage {
  return {
    ...userRow(index, content, at),
    senderUserId: "user-dana",
    senderLabel: "Dana Okafor",
  };
}

/** The viewer, the bot, a teammate, then the bot again. */
const GROUP_ROWS: ReadonlyArray<ChatMessage> = [
  userRow(0, "Is the deploy green?", 100),
  bubbleRow(1, "Yes, it is green.", 110, false),
  bubbleRow(2, "Rollback is ready.", 120, false),
  teammateRow(3, "Can you also check staging?", 130),
  bubbleRow(4, "Staging is green too.", 140, false),
];

/** {@link scene} in a team environment's chat. */
function teamScene(messages: ReadonlyArray<ChatMessage>): SceneProps {
  return { ...scene(null, messages), teamChat: true };
}

const MASCOT = `[data-testid="bot-mascot-${BOT}"]`;

beforeEach(() => {
  // jsdom has no ResizeObserver, which the strip beside a bubble measures with.
  vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  installOldHistoryEnvironment();
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: VIEWER_ID,
      userName: "Vera Viewer",
      email: "vera@example.com",
    },
  });
});

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
  useAuthStore.setState({ status: "signed-out", profile: null });
  useCourierGroupChatStore.setState({ chatIds: {} });
  clearCourierReply({ hostId: HOST, chatId: BOT });
});

function rowOfMessage(id: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(
    `[data-message-id="${id}"][data-row-key]`,
  );
  if (row === null) throw new Error(`row ${id} is not drawn`);
  return row;
}

describe("a bot's chat bubbles when another person writes in it", () => {
  it("draws the mascot once per bot run, the teammate's avatar and name, and no face on the viewer's rows", async () => {
    mount(teamScene(GROUP_ROWS));
    await settle();

    // Two bot runs, each opened with one mascot, though the first holds two rows.
    expect(document.querySelectorAll(MASCOT)).toHaveLength(2);
    expect(rowOfMessage("message-1").querySelector(MASCOT)).not.toBeNull();
    expect(rowOfMessage("message-2").querySelector(MASCOT)).toBeNull();
    expect(rowOfMessage("message-4").querySelector(MASCOT)).not.toBeNull();

    const teammate = rowOfMessage("message-3");
    expect(within(teammate).getByText("Dana Okafor")).toBeTruthy();
    expect(within(teammate).getAllByTestId("person-avatar")).toHaveLength(1);
    expect(
      teammate.querySelector('[data-courier-author="person"]'),
    ).not.toBeNull();

    const mine = rowOfMessage("message-0");
    expect(mine.querySelector("[data-courier-author]")).toBeNull();
    expect(within(mine).queryByTestId("person-avatar")).toBeNull();
  });

  it("shows no mascot or avatar in a chat only the viewer writes in", async () => {
    mount(
      teamScene([
        userRow(0, "Is the deploy green?", 100),
        bubbleRow(1, "Yes, it is green.", 110, false),
      ]),
    );
    await settle();

    expect(document.querySelector("[data-courier-author]")).toBeNull();
    expect(document.querySelector(MASCOT)).toBeNull();
    expect(screen.queryByTestId("person-avatar")).toBeNull();
  });

  // A fork keeps the senders of the messages it copied.
  it("shows no mascot or avatar in a person's own chat that holds another person's messages", async () => {
    mount(scene(null, GROUP_ROWS));
    await settle();

    expect(
      document.querySelectorAll("[data-message-id]").length,
    ).toBeGreaterThan(0);
    expect(document.querySelector("[data-courier-author]")).toBeNull();
    expect(document.querySelector(MASCOT)).toBeNull();
    expect(screen.queryByTestId("person-avatar")).toBeNull();
    expect(useCourierGroupChatStore.getState().chatIds).not.toHaveProperty(BOT);
  });

  it("shows the faces once the chat is known to be a team environment's", async () => {
    const mounted = mount(scene(null, GROUP_ROWS));
    await settle();

    mounted.update({ teamChat: true });
    await settle();

    expect(document.querySelectorAll(MASCOT)).toHaveLength(2);
    expect(screen.getAllByTestId("person-avatar")).toHaveLength(1);
  });

  it("stays a group chat after the teammate's rows are gone from the list", async () => {
    const mounted = mount(teamScene(GROUP_ROWS));
    await settle();
    expect(useCourierGroupChatStore.getState().chatIds).toHaveProperty(BOT);

    mounted.update({
      messages: GROUP_ROWS.filter((row) => row.senderUserId === undefined),
    });
    await settle();

    expect(screen.queryByTestId("person-avatar")).toBeNull();
    expect(document.querySelectorAll(MASCOT).length).toBeGreaterThan(0);
  });

  it("names the teammate as the author when the viewer replies to their bubble", async () => {
    mount(teamScene(GROUP_ROWS));
    await settle();

    const reply = within(rowOfMessage("message-3")).getByRole("button", {
      name: "Reply",
    });
    fireEvent.click(reply);

    expect(readCourierReply({ hostId: HOST, chatId: BOT })).toMatchObject({
      author: "Dana Okafor",
      text: "Can you also check staging?",
      quoted: { kind: "message", messageId: "message-3" },
    });
  });

  it("names the viewer as the author when they reply to their own bubble", async () => {
    mount(teamScene(GROUP_ROWS));
    await settle();

    fireEvent.click(
      within(rowOfMessage("message-0")).getByRole("button", { name: "Reply" }),
    );

    expect(readCourierReply({ hostId: HOST, chatId: BOT })?.author).toBe("You");
  });
});

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

function sentBy(userId: string, messageId: string, at: number): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId },
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    timestamp: at,
    sessionAnchor: null,
  };
}

/** The viewer's message, a teammate's, then the viewer's again. */
const TRANSCRIPT: ReadonlyArray<OpenMessage> = [
  sentBy(VIEWER_ID, "mine-before", 1),
  sentBy("user-dana", "theirs", 2),
  sentBy(VIEWER_ID, "mine-after", 3),
];

/** The rows as the list holds them: each carries the content its edit would open. */
const ACTION_ROWS: ReadonlyArray<ChatMessage> = [
  {
    ...userRow(0, "Before the teammate", 100),
    persistentMessageId: "mine-before",
    structuredContent: CONTENT,
  },
  {
    ...teammateRow(1, "The teammate's message", 110),
    persistentMessageId: "theirs",
    structuredContent: CONTENT,
  },
  {
    ...userRow(2, "After the teammate", 120),
    persistentMessageId: "mine-after",
    structuredContent: CONTENT,
  },
];

function wrapper({ children }: { children: ReactNode }): ReactNode {
  return <TabHostProvider hostId={HOST}>{children}</TabHostProvider>;
}

/** The chat's real message actions, as the chat tile hands them to the list. */
function realMessageActions() {
  const input: ChatMessageActionsInput = {
    dispatchUi: () => undefined,
    activeInlineEdit: null,
    canModifyMessages: true,
    sendWaits: false,
    sendWaitsRefusal: () => null,
    canAct: true,
    messageDelivery: null,
    setupCardShown: false,
    workingRowShown: false,
    interviewDeliveryRetryProtocolSupported: false,
    currentComposerSettings: SETTINGS,
    editSettings: SETTINGS,
    slashCatalog: null,
    mentionRoots: [],
    fallbackToGlobalMentionRoots: false,
    isActive: true,
    currentEpicId: "epic-1",
    node: { id: BOT, instanceId: "tile-1", name: "Chat" },
    chatTitle: null,
    forkParent: { kind: "known", parentId: null },
    messages: TRANSCRIPT,
    events: [],
    transcriptWindow: null,
    profile: {
      userId: VIEWER_ID,
      userName: "Vera Viewer",
      email: "vera@example.com",
    },
    chatActions: fakeChatActions(() => null),
    pendingActions: {},
    acceptedActions: {},
    confirmingDeleteMessageId: null,
    setForkTarget: () => undefined,
    worktreeBinding: null,
    revertOnEditOpen: false,
    revertOnEditRevertArtifacts: true,
    messageInput: true,
    queuedCount: 0,
    supplyFiles: supplyWithNoComputer,
    getDraftBlobBridgeSupported: () => false,
  };
  return renderHook(() => useChatMessageActions(input), { wrapper }).result
    .current.messageActionsFor;
}

describe("what each person's bubble offers in a group chat, with the chat's real message actions", () => {
  async function mountWithActions(): Promise<void> {
    mount({
      ...teamScene(ACTION_ROWS),
      getMessageActions: realMessageActions(),
    });
    await settle();
  }

  function buttonNames(row: HTMLElement): string[] {
    return within(row)
      .queryAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? "");
  }

  it("gives a teammate's bubble Reply, Create thread, Message details and Copy text, and no Edit", async () => {
    await mountWithActions();

    const names = buttonNames(rowOfMessage("message-1"));

    // More holds one entry, Copy text, so it is drawn as that button.
    expect(names).toEqual(
      expect.arrayContaining([
        "Reply",
        "Create thread",
        "Message details",
        "Copy text",
      ]),
    );
    expect(names).not.toContain("Edit");
  });

  it("gives the viewer's message after the teammate's an Edit, and the one above it none", async () => {
    await mountWithActions();

    expect(buttonNames(rowOfMessage("message-2"))).toContain("Edit");
    expect(buttonNames(rowOfMessage("message-0"))).not.toContain("Edit");
  });
});

describe("a bot's chat becoming a group chat", () => {
  it("keeps the rows it held, with what they hold, and shows the mascot", async () => {
    const before: ReadonlyArray<ChatMessage> = [
      userRow(0, "Is the deploy green?", 100),
      bubbleRow(1, "Yes, it is green.", 110, false),
    ];
    const mounted = mount(teamScene(before));
    await settle();
    const botBubble = rowOfMessage("message-1").querySelector(
      "[data-courier-bubble]",
    );
    const viewerColumn = rowOfMessage("message-0").querySelector(
      "[data-user-message-display]",
    );
    if (botBubble === null || viewerColumn === null) {
      throw new Error("the rows are not drawn");
    }
    // A field a row holds, placed beside the bubble where React keeps no
    // record of it: it survives only if the bubble's parent does.
    const field = document.createElement("input");
    botBubble.parentElement?.append(field);
    field.focus();
    field.value = "half a sentence";
    expect(document.querySelector(MASCOT)).toBeNull();

    mounted.update({
      messages: [...before, teammateRow(2, "Can you also check staging?", 120)],
    });
    await settle();

    expect(document.querySelector(MASCOT)).not.toBeNull();
    expect(
      rowOfMessage("message-1").querySelector("[data-courier-bubble]"),
    ).toBe(botBubble);
    expect(
      rowOfMessage("message-0").querySelector("[data-user-message-display]"),
    ).toBe(viewerColumn);
    expect(document.body.contains(field)).toBe(true);
    expect(field.value).toBe("half a sentence");
    expect(document.activeElement).toBe(field);
  });
});

describe("a group chat's faces, for a screen reader", () => {
  it("names the bot before each of its runs and hides a teammate's picture, which their name labels", async () => {
    mount(teamScene(GROUP_ROWS));
    await settle();

    // "Old bot" is the bot's title in the scene.
    expect(within(rowOfMessage("message-1")).getByText("Old bot")).toBeTruthy();
    expect(within(rowOfMessage("message-2")).queryByText("Old bot")).toBeNull();
    expect(within(rowOfMessage("message-4")).getByText("Old bot")).toBeTruthy();
    const avatar = within(rowOfMessage("message-3")).getByTestId(
      "person-avatar",
    );
    expect(avatar.closest('[aria-hidden="true"]')).not.toBeNull();
  });
});

describe("a teammate the chat cannot name", () => {
  const UNNAMED: ReadonlyArray<ChatMessage> = [
    userRow(0, "Is the deploy green?", 100),
    {
      ...userRow(1, "Can you also check staging?", 110),
      senderUserId: "user-dana",
      senderLabel: "user-dana",
    },
  ];

  it("shows as Teammate and is named so when the viewer replies to them", async () => {
    mount(teamScene(UNNAMED));
    await settle();

    const row = rowOfMessage("message-1");
    expect(within(row).getByText("Teammate")).toBeTruthy();
    expect(within(row).queryByText("user-dana")).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: "Reply" }));

    expect(readCourierReply({ hostId: HOST, chatId: BOT })?.author).toBe(
      "Teammate",
    );
  });
});

const ENG: ExternalMessagePlace = {
  id: "C-eng",
  name: "#eng",
  kind: "public",
  shared: false,
  thread: null,
  threadTitle: null,
  message: "vendor-1",
  asked: true,
  url: null,
  botsInARow: null,
};

/** A guest's message as the host stores it: under the chat's owner. */
function sentFromOutside(
  ownerUserId: string,
  displayName: string,
  at: number,
): OpenMessage {
  return {
    role: "user",
    messageId: displayName,
    sender: { type: "user", userId: ownerUserId },
    message: {
      kind: "external",
      content: CONTENT,
      sender: { displayName, provider: "slack", standing: "outside" },
      replyable: true,
      late: false,
      place: ENG,
    },
    timestamp: at,
    sessionAnchor: null,
  };
}

/** A webhook's request as the host stores it: under the chat's owner too. */
function sentToWebhook(ownerUserId: string, at: number): OpenMessage {
  return {
    role: "user",
    messageId: "request",
    sender: { type: "user", userId: ownerUserId },
    message: {
      kind: "external",
      content: CONTENT,
      sender: { displayName: null, provider: "webhook" },
      replyable: false,
      late: false,
      webhook: {
        bindingId: "b1",
        name: "Alerts",
        title: "Disk is full",
        fields: [],
        raw: "{}",
        cut: false,
        test: false,
      },
    },
    timestamp: at,
    sessionAnchor: null,
  };
}

/** A guest's reaction to the bot's post: one line, and no message of theirs. */
function reactedOutside(displayName: string, at: number): OpenMessage {
  return {
    role: "user",
    messageId: displayName,
    sender: { type: "user", userId: VIEWER_ID },
    message: {
      kind: "external",
      content: CONTENT,
      sender: { displayName, provider: "slack", standing: "outside" },
      replyable: true,
      late: false,
      place: ENG,
      note: { kind: "reaction", emoji: "👍", removed: false },
    },
    timestamp: at,
    sessionAnchor: null,
  };
}

/** What a bot is told once its service is connected to another account. */
function changedAccount(messageId: string, at: number): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: VIEWER_ID },
    message: {
      kind: "external",
      content: CONTENT,
      sender: { displayName: null, provider: "pagerduty", standing: "app" },
      replyable: false,
      late: false,
      note: { kind: "account_changed", from: "acme", to: "globex" },
    },
    timestamp: at,
    sessionAnchor: null,
  };
}

/** What a trigger brought: one event, or several told in one message. */
function broughtByTrigger(
  messageId: string,
  at: number,
  batch: ExternalMessageEvent["batch"],
): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: VIEWER_ID },
    message: {
      kind: "external",
      content: CONTENT,
      sender: { displayName: null, provider: "sentry", standing: "app" },
      replyable: false,
      late: false,
      event: {
        title: batch === null ? "TypeError in checkout" : "2 issues",
        url: "https://acme.sentry.io/issues/42/",
        reference: "CHECKOUT-42",
        facts: ["checkout"],
        triggers: [],
        batch,
      },
    },
    timestamp: at,
    sessionAnchor: null,
  };
}

/** The rows the app makes of `messages` for the viewer, who can name nobody. */
function rowsOf(
  messages: ReadonlyArray<OpenMessage>,
): ReadonlyArray<ChatMessage> {
  return rowsNaming(messages, () => null);
}

function rowsNaming(
  messages: ReadonlyArray<OpenMessage>,
  identify: (userId: string) => PersonIdentity | null,
): ReadonlyArray<ChatMessage> {
  const display = renderedMessagesDisplayContext(
    {
      profile: {
        userId: VIEWER_ID,
        userName: "Vera Viewer",
        email: "vera@example.com",
      },
      collaborators: [],
      modelLabels: new Map(),
      modelReasoningLabels: new Map(),
      modelServiceTierLabels: new Map(),
    },
    identify,
    null,
  );
  const input: RenderedMessagesInput = {
    messages,
    events: [],
    rowContext: {},
    pendingUserMessages: [],
    withdrawnMessageId: null,
    liveAssistantMessage: null,
    activeTurn: null,
    runStatus: "idle",
    setupCardWindows: [],
    epicId: EPIC_ID,
    ownerId: BOT,
    ownerKind: "chat",
    viewTabId: "tab-1",
  };
  return renderHook(() => useRenderedMessages(input, display)).result.current;
}

function ownChatBy(userId: string): void {
  const store = __getOpenEpicRegistryForTests().peek(EPIC_ID)?.store;
  if (store === undefined) throw new Error("the task is not warm");
  act(() => {
    store.setState(({ chats }) => ({
      chats: {
        ...chats,
        byId: { ...chats.byId, [BOT]: { ...chats.byId[BOT], userId } },
      },
    }));
  });
}

function displayColumnOf(id: string): HTMLElement {
  const column = rowOfMessage(id).querySelector<HTMLElement>(
    "[data-user-message-display]",
  );
  if (column === null) throw new Error(`column ${id} is not drawn`);
  return column;
}

async function openOutsideMessages(): Promise<void> {
  const line = within(screen.getByTestId("outside-fold")).getByRole("button");
  if (line.getAttribute("aria-expanded") === "false") {
    fireEvent.click(line);
    await settle();
  }
  const cards = within(screen.getByTestId("outside-activity-cards"));
  for (const button of cards.getAllByRole("button")) {
    if (button.getAttribute("aria-expanded") !== "true")
      fireEvent.click(button);
  }
  await settle();
}

it("shows the outside writer's face, name and place on the left in the activity tab", async () => {
  const drawn = drawRun(
    [outsideRow(priya("message", 1))],
    { events: [], activeTurn: null },
    [],
    asListed,
  );
  const [line] = drawn.lines.values();
  const node = makeOutsideActivityTileRef({
    epicId: EPIC_ID,
    chatId: BOT,
    hostId: HOST,
    ownerUserId: VIEWER_ID,
    courier: true,
    lineId: line.id,
    day: line.day,
    place: null,
    name: line.name,
    filter: "all",
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TabHostProvider hostId={HOST}>
        <TooltipProvider>
          <CourierSkinContext value>
            <ActivityGroupOpenStoreProvider store={null}>
              <OutsideActivityView
                node={node}
                line={line}
                onFilter={vi.fn()}
                onDemand={vi.fn()}
              />
            </ActivityGroupOpenStoreProvider>
          </CourierSkinContext>
        </TooltipProvider>
      </TabHostProvider>
    </QueryClientProvider>,
  );
  await settle();
  fireEvent.click(screen.getByRole("button", { name: /Priya Shah/ }));
  await settle();
  expect(screen.getByTestId("person-avatar").textContent).toBe("PS");
  expect(
    screen.getByText(
      (_, element) =>
        element?.hasAttribute("data-chat-find-unit") === true &&
        element.textContent === "Priya Shah · #eng",
    ),
  ).toBeTruthy();
  expect(
    document
      .querySelector("[data-user-message-display]")
      ?.classList.contains("items-start"),
  ).toBe(true);
});

describe("messages from outside, in a bot's thread", () => {
  it("shows no bot's face in a person's own chat, folded or open, only the writer's", async () => {
    mount(
      scene(null, [
        ...rowsOf([
          sentFromOutside(VIEWER_ID, "Dan Kim", 1),
          changedAccount(connectionNoteId("install-1", "delivery-1"), 2),
        ]),
        bubbleRow(1, "Yes, it is green.", 110, false),
      ]),
    );
    await settle();
    expect(document.querySelector("[data-courier-author]")).toBeNull();
    expect(document.querySelector(MASCOT)).toBeNull();

    await openOutsideMessages();
    expect(
      [...document.querySelectorAll("[data-courier-author]")].map((mark) =>
        mark.getAttribute("data-courier-author"),
      ),
    ).toEqual(["person"]);
    expect(document.querySelector(MASCOT)).toBeNull();
    expect(useCourierGroupChatStore.getState().chatIds).not.toHaveProperty(BOT);
  });

  it("gives a connection's note the bot's face in a team's chat", async () => {
    const id = connectionNoteId("install-1", "delivery-1");
    mount(
      teamScene(
        rowsOf([
          sentFromOutside("env_team", "Dan Kim", 1),
          changedAccount(id, 2),
        ]),
      ),
    );
    await settle();

    const note = rowOfMessage(id);
    expect(note.querySelector('[data-courier-author="bot"]')).not.toBeNull();
    expect(note.querySelector(MASCOT)).not.toBeNull();
    expect(within(note).queryByTestId("person-avatar")).toBeNull();
  });

  it("gives each writer their own face and names them once on a team's computer", async () => {
    mount(
      scene(
        null,
        rowsOf([
          sentFromOutside("env_team", "Dan Kim", 1),
          sentFromOutside("env_team", "Eve Moss", 2),
        ]),
      ),
    );
    await settle();
    await openOutsideMessages();

    const dan = within(rowOfMessage("Dan Kim"));
    expect(dan.getByTestId("person-avatar").textContent).toBe("DK");
    expect(dan.getAllByText("Dan Kim")).toHaveLength(1);
    const eve = within(rowOfMessage("Eve Moss"));
    expect(eve.getByTestId("person-avatar").textContent).toBe("EM");
    expect(eve.getAllByText("Eve Moss")).toHaveLength(1);
    expect(screen.queryByText("Teammate")).toBeNull();
  });

  it("draws outside writers on the other side with their own faces in a chat the viewer owns, separate from the viewer's own messages", async () => {
    mount(
      scene(
        null,
        rowsOf([
          sentBy(VIEWER_ID, "mine-before", 1),
          sentFromOutside(VIEWER_ID, "Dan Kim", 2),
          sentFromOutside(VIEWER_ID, "Eve Moss", 3),
          sentBy(VIEWER_ID, "mine-after", 4),
        ]),
      ),
    );
    ownChatBy(VIEWER_ID);
    await settle();
    await openOutsideMessages();

    for (const [id, initials] of [
      ["Dan Kim", "DK"],
      ["Eve Moss", "EM"],
    ] as const) {
      const row = rowOfMessage(id);
      expect(
        row.querySelector('[data-courier-author="person"]'),
      ).not.toBeNull();
      expect(within(row).getByTestId("person-avatar").textContent).toBe(
        initials,
      );
      expect(within(row).getAllByText(id)).toHaveLength(1);
      const column = displayColumnOf(id);
      expect(column.classList.contains("items-start")).toBe(true);
      expect(column.classList.contains("items-end")).toBe(false);
    }

    for (const id of ["mine-before", "mine-after"]) {
      const row = rowOfMessage(id);
      expect(row.querySelector("[data-courier-author]")).toBeNull();
      expect(within(row).queryByTestId("person-avatar")).toBeNull();
      const column = displayColumnOf(id);
      expect(column.classList.contains("items-end")).toBe(true);
      expect(column.classList.contains("items-start")).toBe(false);
    }
    expect(screen.queryByText("Teammate")).toBeNull();
  });

  it("starts the line naming a writer and their place on their side", async () => {
    mount(scene(null, rowsOf([sentFromOutside(VIEWER_ID, "Dan Kim", 1)])));
    await settle();
    await openOutsideMessages();

    const head = within(rowOfMessage("Dan Kim")).getByText(
      (_, element) =>
        element?.hasAttribute("data-chat-find-unit") === true &&
        element.textContent === "Dan Kim · #eng",
    ).parentElement;
    expect(head?.classList.contains("justify-end")).toBe(false);
  });

  it("starts a line saying what happened there on that side too", async () => {
    mount(scene(null, rowsOf([reactedOutside("Dan Kim", 1)])));
    await settle();
    await openOutsideMessages();

    const words = within(rowOfMessage("Dan Kim")).getByText(/^reacted 👍/);
    expect(words.closest(".justify-end")).toBeNull();
  });

  it("gives nobody a face for a line saying what happened there", async () => {
    mount(
      scene(null, [
        userRow(0, "Is the deploy green?", 100),
        bubbleRow(1, "Yes, it is green.", 110, false),
        ...rowsOf([reactedOutside("Dan Kim", 120)]),
      ]),
    );
    await settle();
    await openOutsideMessages();

    expect(rowOfMessage("Dan Kim").textContent).toContain("Dan Kim reacted 👍");
    expect(document.querySelector("[data-courier-author]")).toBeNull();
  });

  it.each([
    { name: "an event", batch: null },
    {
      name: "several events",
      batch: { count: 2, firstAt: 60_000, lastAt: 120_000 },
    },
  ])("gives nobody a face for $name a trigger brought", async ({ batch }) => {
    mount(
      scene(null, [
        userRow(0, "Is the deploy green?", 100),
        bubbleRow(1, "Yes, it is green.", 110, false),
        ...rowsOf([broughtByTrigger("brought", 120, batch)]),
      ]),
    );
    await settle();
    await openOutsideMessages();

    expect(rowOfMessage("brought").textContent).toContain(
      batch === null ? "TypeError in checkout" : "2 issues",
    );
    expect(document.querySelector("[data-courier-author]")).toBeNull();
  });

  it("gives nobody a face and starts on the left for an event without event details", async () => {
    const withoutDetails: OpenMessage = {
      role: "user",
      messageId: "older-event",
      sender: { type: "user", userId: VIEWER_ID },
      message: {
        kind: "external",
        content: CONTENT,
        sender: { displayName: null, provider: "sentry", standing: "app" },
        replyable: false,
        late: false,
      },
      timestamp: 120,
      sessionAnchor: null,
    };
    mount(
      scene(null, [
        userRow(0, "Is the deploy green?", 100),
        bubbleRow(1, "Yes, it is green.", 110, false),
        ...rowsOf([withoutDetails]),
      ]),
    );
    await settle();
    await openOutsideMessages();

    expect(rowOfMessage("older-event").textContent).toContain("Sentry · Event");
    expect(document.querySelector("[data-courier-author]")).toBeNull();
    const column = displayColumnOf("older-event");
    expect(column.classList.contains("items-start")).toBe(true);
    expect(column.classList.contains("items-end")).toBe(false);
  });

  it.each(["env_team", VIEWER_ID])(
    "gives a webhook's request no face and names its webhook in a reply's quote where the chat's owner is %s",
    async (ownerUserId) => {
      const rows = rowsOf([sentToWebhook(ownerUserId, 1)]);
      mount(scene(null, rows));
      await settle();
      await openOutsideMessages();

      expect(rowOfMessage("request").textContent).toContain("Disk is full");
      expect(document.querySelector("[data-courier-author]")).toBeNull();
      expect(screen.queryByTestId("person-avatar")).toBeNull();
      expect(
        buildReplyQuoteIndex(rows, null).personAuthors.get("request"),
      ).toBe("Alerts");
    },
  );

  it.each(["env_team", VIEWER_ID])(
    "names the writer in a reply's quote where the chat's owner is %s",
    (ownerUserId) => {
      const rows = rowsOf([sentFromOutside(ownerUserId, "Dan Kim", 1)]);

      expect(
        buildReplyQuoteIndex(rows, null).personAuthors.get("Dan Kim"),
      ).toBe("Dan Kim");
    },
  );

  it("does not count a webhook's request as a group chat, and quotes its webhook without a sender label", async () => {
    const webhookRows = rowsOf([sentToWebhook("env_team", 120)]);
    mount(
      scene(null, [
        userRow(0, "Is the deploy green?", 100),
        bubbleRow(1, "Yes, it is green.", 110, false),
        ...webhookRows,
      ]),
    );
    await settle();

    expect(document.querySelector(MASCOT)).toBeNull();
    expect(useCourierGroupChatStore.getState().chatIds).not.toHaveProperty(BOT);
    expect(
      buildReplyQuoteIndex(
        [{ ...webhookRows[0], senderLabel: null }],
        null,
      ).personAuthors.get("request"),
    ).toBe("Alerts");
  });
});

type OutsideSender = Extract<
  Extract<OpenMessage, { readonly role: "user" }>["message"],
  { readonly kind: "external" }
>["sender"];

/** A message that came in from Slack as `sender`, stored under the viewer. */
function sentAs(messageId: string, sender: OutsideSender): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: VIEWER_ID },
    message: {
      kind: "external",
      content: CONTENT,
      sender,
      replyable: true,
      late: false,
      place: ENG,
    },
    timestamp: 1,
    sessionAnchor: null,
  };
}

const MAIN_BOT = "bot-main";

describe.each([
  ["a worker's chat", { chatKind: "agent", parentId: MAIN_BOT }],
  ["a thread", { chatKind: "thread", threadOf: MAIN_BOT }],
] as const)("messages in the Detailed view of %s", (_chat, record) => {
  async function drawDetailed(
    messages: ReadonlyArray<OpenMessage>,
  ): Promise<Mounted> {
    const mounted = mount({
      ...scene(null, rowsOf(messages)),
      courierSkin: false,
    });
    const store = __getOpenEpicRegistryForTests().peek(EPIC_ID)?.store;
    if (store === undefined) throw new Error("the task is not warm");
    act(() => {
      store.setState(({ chats }) => ({
        chats: {
          allIds: [MAIN_BOT, BOT],
          byId: {
            [MAIN_BOT]: { ...chats.byId[BOT], id: MAIN_BOT },
            [BOT]: { ...chats.byId[BOT], ...record },
          },
        },
      }));
    });
    await settle();
    if (record.chatKind === "agent") await openOutsideMessages();
    else expect(screen.queryByTestId("outside-fold")).toBeNull();
    return mounted;
  }

  function nameLineOf(id: string, words: string): HTMLElement {
    const line = within(rowOfMessage(id)).getByText(
      (_, element) =>
        element?.hasAttribute("data-chat-find-unit") === true &&
        element.textContent === words,
    ).parentElement;
    if (line === null) throw new Error(`${words} stands on no line`);
    return line;
  }

  function sideOf(id: string): "start" | "end" {
    const { classList } = displayColumnOf(id);
    expect(classList.contains("items-start")).toBe(
      !classList.contains("items-end"),
    );
    return classList.contains("items-start") ? "start" : "end";
  }

  it("stands what a person wrote outside at the start: their picture, then their mark, name and time over the message", async () => {
    await drawDetailed([sentFromOutside(VIEWER_ID, "Dan Kim", 1)]);

    const row = within(rowOfMessage("Dan Kim"));
    const picture = row.getByTestId("person-avatar");
    expect(picture.textContent).toBe("DK");
    const nameLine = nameLineOf("Dan Kim", "Dan Kim · #eng");
    expect(within(nameLine).getByRole("img", { name: "Slack" })).toBeTruthy();
    expect(nameLine.querySelector("time")).toBeTruthy();
    expect(picture.compareDocumentPosition(nameLine)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(nameLine.compareDocumentPosition(displayColumnOf("Dan Kim"))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(sideOf("Dan Kim")).toBe("start");
  });

  it("leaves the reader's and a teammate's messages at the end", async () => {
    await drawDetailed([
      sentBy(VIEWER_ID, "mine", 1),
      sentBy("user-dana", "theirs", 2),
      sentFromOutside(VIEWER_ID, "Dan Kim", 3),
    ]);

    expect(sideOf("mine")).toBe("end");
    expect(sideOf("theirs")).toBe("end");
  });

  it("gives a line saying what happened there no picture", async () => {
    await drawDetailed([reactedOutside("Dan Kim", 1)]);

    const row = rowOfMessage("Dan Kim");
    expect(row.textContent).toContain("Dan Kim reacted 👍");
    expect(within(row).queryByTestId("person-avatar")).toBeNull();
    expect(row.querySelector("[data-user-message-display]")).toBeNull();
  });

  it.each([
    [
      "an app",
      { displayName: "Deploybot", provider: "slack", standing: "app" },
      "Deploybot · #eng",
    ],
    [
      "an event that names no one",
      { displayName: null, provider: "slack" },
      "Slack · Event · #eng",
    ],
  ] as const)(
    "leaves a message from %s at the end, with no picture",
    async (_from, sender, name) => {
      await drawDetailed([sentAs("event", sender)]);

      expect(nameLineOf("event", name)).toBeTruthy();
      expect(
        within(rowOfMessage("event")).queryByTestId("person-avatar"),
      ).toBeNull();
      expect(sideOf("event")).toBe("end");
    },
  );

  it("shows a webhook's request under no one, with an outside writer's message at the start", async () => {
    await drawDetailed([
      sentToWebhook(VIEWER_ID, 1),
      sentFromOutside(VIEWER_ID, "Dan Kim", 2),
    ]);

    const request = rowOfMessage("request");
    expect(request.textContent).toContain("Disk is full");
    expect(within(request).queryByTestId("person-avatar")).toBeNull();
    expect(request.querySelector("[data-outside-writer]")).toBeNull();
    expect(
      within(rowOfMessage("Dan Kim")).getByTestId("person-avatar").textContent,
    ).toBe("DK");
  });

  it("draws one picture of the outside writer once the bubbles are back", async () => {
    const mounted = await drawDetailed([
      sentFromOutside(VIEWER_ID, "Dan Kim", 1),
    ]);
    mounted.update({ courierSkin: true });
    await settle();
    await openOutsideMessages();

    expect(
      within(rowOfMessage("Dan Kim")).getAllByTestId("person-avatar"),
    ).toHaveLength(1);
  });
});

describe("messages from outside, read by somebody other than the bot's owner", () => {
  /** The owner, whom this reader can name and picture. */
  const OWNER: PersonIdentity = {
    userId: "user-olive",
    displayName: "Olive Owner",
    avatarUrl: "https://example.test/olive.png",
  };

  async function read(messages: ReadonlyArray<OpenMessage>): Promise<void> {
    mount(
      teamScene(
        rowsNaming(messages, (userId) =>
          userId === OWNER.userId ? OWNER : null,
        ),
      ),
    );
    ownChatBy(OWNER.userId);
    await settle();
    await openOutsideMessages();
  }

  it("shows a webhook's request with no name and no picture beside what the owner wrote", async () => {
    await read([
      sentBy(OWNER.userId, "typed", 1),
      sentToWebhook(OWNER.userId, 2),
    ]);

    expect(
      within(rowOfMessage("typed")).getByText("Olive Owner"),
    ).not.toBeNull();
    const request = rowOfMessage("request");
    expect(request.textContent).toContain("Disk is full");
    expect(request.querySelector("[data-courier-author]")).toBeNull();
    expect(within(request).queryByText(/Olive Owner|Teammate/)).toBeNull();
    expect(within(request).queryByTestId("person-avatar")).toBeNull();
  });

  it("is no group chat where only a webhook wrote", async () => {
    await read([sentToWebhook(OWNER.userId, 1)]);

    expect(document.querySelector("[data-courier-author]")).toBeNull();
    expect(Object.keys(useCourierGroupChatStore.getState().chatIds)).toEqual(
      [],
    );
  });

  it("names the writer in another service, never the owner", async () => {
    await read([sentFromOutside(OWNER.userId, "Dan Kim", 1)]);

    const row = within(rowOfMessage("Dan Kim"));
    expect(row.getAllByText("Dan Kim")).toHaveLength(1);
    expect(row.getByTestId("person-avatar").textContent).toBe("DK");
    expect(row.queryByText(/Olive Owner|Teammate/)).toBeNull();
  });
});

/** The bot asks, and request `r1`'s answer is delivered apart from its card. */
function answeredRows(
  settled: ChatRequestSettlement,
): ReadonlyArray<ChatMessage> {
  const approval = {
    id: "approval",
    kind: "approval" as const,
    toolName: "bash",
    description: null,
    inputSummary: "ls",
    inputDetail: null,
    decision: { approved: true, reason: null },
    request: stampOf("r1", null, settled),
  };
  return [
    userRow(0, "Is the deploy green?", 100),
    {
      ...bubbleRow(1, "May I run it?", 110, false),
      segments: [approval],
    },
    // Another bubble between, so the answer is drawn apart from its card.
    bubbleRow(2, "Working on it.", 115, false),
    {
      ...userRow(3, "", 120),
      id: requestAnswerMessageId("r1"),
      agentSenderInfo: {
        agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
        senderTitle: null,
        expectReply: false,
        responseId: null,
      },
    },
  ];
}

describe("an answer to the bot's request, in a chat the viewer does not own", () => {
  it("sits on the left as another person's when the owner gave it, and as the viewer's once the owner is their team", async () => {
    mount(teamScene(answeredRows(settlement({ by: "owner" }))));
    await settle();

    const answer = rowOfMessage(requestAnswerMessageId("r1"));
    expect(
      answer.querySelector('[data-courier-author="person"]'),
    ).not.toBeNull();
    // The chat's owner is not a name this scene can resolve.
    expect(within(answer).getByText("Teammate")).toBeTruthy();
    expect(answer.textContent).toContain("An answer to an earlier request");
    expect(
      rowOfMessage("message-0").querySelector("[data-courier-author]"),
    ).toBeNull();

    // On a team's computer every member answers as the owner.
    ownChatBy("env_team");
    await settle();
    const own = rowOfMessage(requestAnswerMessageId("r1"));
    expect(own.querySelector('[data-courier-author="person"]')).toBeNull();
    expect(within(own).queryByText("Teammate")).toBeNull();
  });

  it.each([
    { whose: "a colleague's", byUserId: "user-dana", name: "Dana Okafor" },
    { whose: "the viewer's own", byUserId: VIEWER_ID, name: undefined },
  ])(
    "sits on its giver's side on a team's computer: $whose",
    async ({ byUserId, name }) => {
      mount({
        ...teamScene(answeredRows(settlement({ by: "owner", byUserId }))),
        members: (id) =>
          id === "user-dana"
            ? { displayName: "Dana Okafor", avatarUrl: null }
            : null,
      });
      ownChatBy("env_team");
      await settle();

      const answer = rowOfMessage(requestAnswerMessageId("r1"));
      expect(
        answer.querySelector("[data-courier-author-name]")?.textContent,
      ).toBe(name);
      expect(displayColumnOf(requestAnswerMessageId("r1")).classList).toContain(
        name === undefined ? "items-end" : "items-start",
      );
    },
  );
});
