import "../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect, type ReactNode } from "react";
import type { ThreadStartMessage } from "@traycer/protocol/host/epic/thread-starts";
import {
  buildChatFindRows,
  threadOpeningFindRow,
  type ChatFindUnit,
} from "@/components/chat/chat-find";
import type { ChatCollapsibleKey } from "@/components/chat/chat-collapsible-key";
import { queryMountedChatFindUnit } from "@/components/chat/chat-find-highlighter";
import { SeededChatTimeline } from "@/components/chat/chat-timeline";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { expectUnits } from "@/components/chat/__tests__/chat-find-drawn-units";
import { PLAIN_FIND_RENDERING } from "@/components/chat/__tests__/chat-find-rendering-fixture";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { MARKS } from "@/components/chat/__tests__/chat-message-user-body-fixtures";
import { sendTool } from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import { markCourierExchange } from "@/components/courier/courier-bot-exchanges";
import {
  CourierChatScopeContext,
  type CourierChatScope,
} from "@/components/courier/courier-chat-scope";
import {
  markCourierDocuments,
  type CourierDocumentChange,
} from "@/components/courier/courier-documents";
import {
  courierDocumentsListFindUnitId,
  courierLineFindUnitId,
  courierThreadFindUnitId,
  THREAD_OPENING_FIND_ID,
} from "@/components/courier/courier-find-units";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { CourierThreadContext } from "@/components/courier/courier-thread-context";
import { CourierThreadStart } from "@/components/courier/courier-thread-start";
import {
  courierBubbleTimeLabel,
  courierClockLabel,
} from "@/components/courier/courier-time-label";
import { ThreadStartAnswerContext } from "@/components/courier/thread-start-tile-context";
import {
  useCourierNames,
  type CourierNames,
} from "@/components/courier/use-courier-names";
import {
  useThreadOpening,
  type ThreadOpening,
} from "@/components/courier/use-thread-opening";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSetChatFindForcedOpen } from "@/stores/chats/chat-find-force-store-context";
import type {
  ChatMessage as ChatMessageModel,
  MessageSegment,
} from "@/stores/composer/chat-store";
import { publishCourierThreadSummary } from "@/stores/courier/courier-thread-summary-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { courierDocumentChange } from "./courier-document-test-support";
import {
  addDeletedArtifactRecord,
  documentArtifact,
  type DocumentTaskSession,
} from "./courier-documents-list-test-data";

vi.mock("@/components/chat/segments/snapshot-hash-inline-diff", () => ({
  SnapshotHashInlineDiff: () => <div>inline diff words</div>,
}));

const TASK = "find-drawn-names-task";
const HOST = "host-a";
const BOT = "bot-chat";
const THREAD = "thread-chat";
const TILE = "find-drawn-names-tile";
const READER = "reader-1";
const AT = new Date(2026, 11, 17, 10, 30).getTime();

const BOT_SCOPE: CourierChatScope = {
  taskId: TASK,
  chatId: BOT,
  hostId: HOST,
  botChatId: BOT,
  botName: "Deploy bot",
  botTitle: "Deploy bot",
  canCreateThread: true,
};

let forceOpen: (key: ChatCollapsibleKey, open: boolean) => void;
let readNames: () => CourierNames;
let threadOpening: ThreadOpening | null;

/** The hooks find reads with, under the same providers as what is drawn. */
function FindProbe(): null {
  const setForcedOpen = useSetChatFindForcedOpen();
  const names = useCourierNames();
  const opening = useThreadOpening();
  useEffect(() => {
    forceOpen = setForcedOpen;
    readNames = names;
    threadOpening = opening;
  }, [names, opening, setForcedOpen]);
  return null;
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useAuthStore.setState({
    profile: {
      userId: READER,
      userName: "Robin Reader",
      email: "robin@example.test",
      avatarUrl: null,
    },
  });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  useAuthStore.setState({ profile: null });
});

const PEERS = ["Atlas", "Boreas", "Cetus", "Draco"];

function openTask(
  artifacts: ReadonlyArray<ArtifactProjection>,
): DocumentTaskSession {
  warmEpic(TASK, [
    chatProjection(BOT, {
      title: "Deploy bot",
      userId: READER,
      hostId: HOST,
      chatKind: "bot",
    }),
    ...PEERS.map((name) =>
      chatProjection(`peer-${name}`, { title: name, chatKind: "bot" }),
    ),
    chatProjection("helper", { title: "release_helper", hostId: HOST }),
    chatProjection(THREAD, {
      title: "Caching plan",
      userId: READER,
      hostId: HOST,
      chatKind: "thread",
      threadOf: BOT,
      anchorMessageId: "anchor-elsewhere",
      anchorAt: AT,
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(TASK);
  if (handle === null) throw new Error("task is not warm");
  handleHostIds.set(handle, HOST);
  handle.store.setState({
    chatRecordStarters: Object.fromEntries(
      [THREAD, "quiet"].map((id) => [chatRecordKey(READER, HOST, id), READER]),
    ),
    artifacts: {
      allIds: artifacts.map((artifact) => artifact.id),
      byId: Object.fromEntries(
        artifacts.map((artifact) => [artifact.id, artifact]),
      ),
    },
  });
  const tabId = useEpicCanvasStore.getState().openEpicTab(TASK, "Task");
  return { handle, tabId };
}

function draw(
  session: DocumentTaskSession,
  scope: CourierChatScope,
  opening: ThreadStartMessage | null,
  body: ReactNode,
): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatExpansionTestProviders tileInstanceId={TILE}>
        <EpicSessionContext value={session.handle}>
          <EpicViewTabContext value={session.tabId}>
            <TabHostProvider hostId={HOST}>
              <TabHostContext value={HOST}>
                <TooltipProvider>
                  <CourierSkinContext value>
                    <CourierChatScopeContext value={scope}>
                      <CourierThreadContext value={MARKS}>
                        <ThreadStartAnswerContext
                          value={{
                            chatId: scope.chatId,
                            start: "present",
                            message: opening,
                          }}
                        >
                          <FindProbe />
                          {body}
                        </ThreadStartAnswerContext>
                      </CourierThreadContext>
                    </CourierChatScopeContext>
                  </CourierSkinContext>
                </TooltipProvider>
              </TabHostContext>
            </TabHostProvider>
          </EpicViewTabContext>
        </EpicSessionContext>
      </ChatExpansionTestProviders>
    </QueryClientProvider>,
  );
}

function drawTranscript(
  session: DocumentTaskSession,
  messages: ReadonlyArray<ChatMessageModel>,
): void {
  const rows = transcriptListRows({
    window: null,
    rendered: messages,
    splitLongTurns: true,
    oldHistory: null,
  });
  draw(
    session,
    BOT_SCOPE,
    null,
    <SeededChatTimeline rows={rows} contentInsetEndAdjustment={0} />,
  );
}

/** The units of the quiet lines and thread chips, with the names read now. */
function quietUnits(
  messages: ReadonlyArray<ChatMessageModel>,
): ReadonlyArray<ChatFindUnit> {
  return buildChatFindRows(messages, TILE, new Set(), {
    ...PLAIN_FIND_RENDERING,
    isBotConversationRow: () => true,
    courierNames: readNames(),
  })
    .flatMap((row) => row.units)
    .filter((unit) => unit.unitId.startsWith("courier-"));
}

function assistant(segments: MessageSegment[]): ChatMessageModel {
  return { ...makeMessage(1, "assistant"), segments };
}

describe("a line naming chats", () => {
  it.each([
    {
      name: "one chat, messaged twice with one not delivered",
      peers: ["Atlas"],
      messages: 2,
      failed: 1,
      text: "Atlas",
      left: ["Messaged", "twice", "not delivered"],
    },
    {
      name: "four chats, two named and two counted",
      peers: PEERS,
      messages: 4,
      failed: 0,
      text: "Atlas\nBoreas",
      left: ["Messaged", "and", "2 others", "Cetus", "Draco"],
    },
  ])(
    "finds only the names of $name",
    ({ peers, messages, failed, ...rest }) => {
      const ids = peers.map((peer) => `peer-${peer}`);
      const line = markCourierExchange(sendTool("sent", "Check the build"), {
        direction: "sent",
        peers: ids,
        messages,
        failed,
        failedPeers: failed === 0 ? [] : ids,
        messageId: null,
      });
      const transcript = [assistant([line])];
      drawTranscript(openTask([]), transcript);

      expectUnits(
        quietUnits(transcript),
        { [courierLineFindUnitId("sent")]: rest.text },
        rest.left,
      );
    },
  );

  it("finds the name on the line for a message the chat received", () => {
    const received = markCourierExchange(
      { ...makeMessage(2, "user"), content: "The build is green" },
      {
        direction: "received",
        peers: ["peer-Atlas"],
        messages: 1,
        failed: 0,
        failedPeers: [],
        messageId: null,
      },
    );
    drawTranscript(openTask([]), [received]);

    expectUnits(
      quietUnits([received]),
      { [courierLineFindUnitId(received.id)]: "Atlas" },
      ["Heard from", "green"],
    );
  });
});

function documentChange(
  artifactId: string,
  title: string,
  kind: CourierDocumentChange["change"],
  changedAt: number,
): CourierDocumentChange {
  return courierDocumentChange({
    artifactId,
    artifactKind: artifactId.startsWith("spec") ? "spec" : "ticket",
    title,
    change: kind,
    changes: 1,
    changedAt,
    diff: null,
  });
}

function documentsLine(
  documents: ReadonlyArray<CourierDocumentChange>,
): ReadonlyArray<ChatMessageModel> {
  const change: MessageSegment = {
    id: "docs",
    kind: "artifact_operation",
    operation: "update",
    artifactKind: "ticket",
    artifactId: documents[0].artifactId,
    title: documents[0].title,
    change: null,
    changedAt: AT,
  };
  return [assistant([markCourierDocuments(change, { documents })])];
}

describe("a line about documents", () => {
  const lineId = courierLineFindUnitId("docs");
  const listId = courierDocumentsListFindUnitId("docs");

  it("finds named documents on the line and counted ones in the list a match opens", () => {
    const documents = [
      documentChange("new-1", "Alpha", "created", 1),
      documentChange("new-2", "Bravo", "created", 2),
      documentChange("spec-1", "Echo", "edited", 3),
      {
        ...documentChange("edit-2", "Foxtrot", "edited", 4),
        changes: 2,
        diff: {
          beforeHash: "before",
          afterHash: "after",
        },
      },
      documentChange("edit-3", "Golf", "edited", 5),
    ];
    const transcript = documentsLine(documents);
    drawTranscript(
      openTask(
        documents.map((document) =>
          documentArtifact(
            document.artifactId,
            document.artifactKind,
            document.title ?? "",
          ),
        ),
      ),
      transcript,
    );
    const units = quietUnits(transcript);
    expect(queryMountedChatFindUnit(document.body, listId)).toBeNull();

    act(() => {
      for (const unit of units) {
        for (const key of unit.owningChain) forceOpen(key, true);
      }
    });
    fireEvent.click(
      screen.getByRole("button", { name: /Foxtrot.*diff|diff.*Foxtrot/i }),
    );
    expect(screen.getByText("inline diff words")).toBeTruthy();

    expectUnits(
      units,
      { [lineId]: "Alpha\nBravo", [listId]: "Golf\nFoxtrot\nEcho" },
      [
        "Created",
        "Updated",
        "and",
        "3 documents",
        "New",
        "Edited",
        "2 edits",
        "inline diff",
      ],
    );
    // The open list draws the line's documents again, where find passes them.
    expectUnits(
      units.filter((unit) => unit.unitId === listId),
      { [listId]: "Golf\nFoxtrot\nEcho" },
      ["Alpha", "Bravo"],
    );
  });

  it("finds a renamed document by its live title and a deleted one by the title it had", () => {
    const documents = [
      documentChange("renamed", "Old plan", "edited", 1),
      documentChange("gone", "Recorded name", "deleted", 2),
    ];
    const session = openTask([
      documentArtifact("renamed", "ticket", "Rollout plan"),
    ]);
    addDeletedArtifactRecord(session, "gone", "Last name");
    const transcript = documentsLine(documents);
    drawTranscript(session, transcript);

    expectUnits(
      quietUnits(transcript),
      { [lineId]: "Rollout plan\nLast name" },
      ["Old plan", "Recorded name", "Updated", "Deleted"],
    );
  });
});

describe("a thread's chip", () => {
  it("finds its title and newest words, under a person's message and a bot's bubble", () => {
    const session = openTask([]);
    const person = { ...makeMessage(2, "user"), content: "Ship it" };
    const bubble = assistant([
      {
        id: "bubble",
        kind: "text",
        markdown: "On it",
        isStreaming: false,
      },
    ]);
    session.handle.store.setState((state) => {
      const chips = [
        chatProjection("asked", {
          title: "Rollback",
          userId: READER,
          hostId: HOST,
          chatKind: "thread",
          threadOf: BOT,
          anchorMessageId: person.id,
        }),
        chatProjection("quiet", {
          title: "Dashboards",
          userId: READER,
          hostId: HOST,
          chatKind: "thread",
          threadOf: BOT,
          anchorMessageId: "bubble",
        }),
      ];
      return {
        chats: {
          allIds: [...state.chats.allIds, ...chips.map((chat) => chat.id)],
          byId: {
            ...state.chats.byId,
            ...Object.fromEntries(chips.map((chat) => [chat.id, chat])),
          },
        },
      };
    });
    publishCourierThreadSummary(
      { hostId: HOST, chatId: "asked" },
      {
        count: 3,
        hasHistory: true,
        newest: {
          author: "bot",
          sender: null,
          text: `**ask** @chat:${TASK}/helper first`,
          at: AT,
        },
      },
    );
    publishCourierThreadSummary(
      { hostId: HOST, chatId: "quiet" },
      { count: 0, hasHistory: false, newest: null },
    );
    const transcript = [person, bubble];
    drawTranscript(session, transcript);
    expect(screen.getByText("Started by you. No replies yet.")).toBeTruthy();

    expectUnits(
      quietUnits(transcript),
      {
        [courierThreadFindUnitId("asked")]:
          "Rollback\nask @release_helper first",
        [courierThreadFindUnitId("quiet")]: "Dashboards",
      },
      [
        "3 Messages",
        courierBubbleTimeLabel(AT, Date.now()),
        "Deploy bot",
        "Started by you",
        "No replies yet",
      ],
    );
  });
});

describe("the top of a thread", () => {
  const scope: CourierChatScope = { ...BOT_SCOPE, chatId: THREAD };

  it.each<{
    readonly from: string;
    readonly message: ThreadStartMessage;
    readonly text: string;
  }>([
    {
      from: "a bot's Markdown message",
      message: { from: "bot", text: "The **canary** is `green`." },
      text: "Caching plan\nThe canary is green.",
    },
    {
      from: "a person's message",
      message: { from: "person", text: "Is **this** safe?" },
      text: "Caching plan\nIs **this** safe?",
    },
  ])("finds its title and $from", ({ message, text }) => {
    draw(
      openTask([]),
      scope,
      message,
      <CourierThreadStart
        taskId={TASK}
        chatId={THREAD}
        sessionHostId={HOST}
        hasMessages
        opener={null}
      />,
    );
    expect(screen.getByText(/^Started by/).textContent).toBe(
      `Started by you from a message at ${courierClockLabel(AT)}`,
    );
    if (threadOpening === null) throw new Error("no thread opening");
    const row = threadOpeningFindRow(threadOpening, "first-row", {
      ...PLAIN_FIND_RENDERING,
      tileInstanceId: TILE,
      courierNames: readNames(),
    });

    expectUnits(row.units, { [THREAD_OPENING_FIND_ID]: text }, [
      "Started by",
      "from a message",
      courierClockLabel(AT),
    ]);
  });
});
