import "./browser-globals";
import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import { renderedMessagesDisplayContext } from "@/lib/chat/sender-display";
import { useRenderedMessages } from "@/stores/chats/rendered-messages";
import { createElement } from "react";
import { TranscriptItems, type ListItem } from "../../ui/chat/segments/items";
import { options, viewInput } from "../../ui/chat/segments/__tests__/fixtures";
import { TranscriptView } from "../../ui/chat/segments/view-rows";
import type { Message } from "@traycer/protocol/persistence/epic/messages";
import type { TranscriptRecords } from "../../client";
import { nameChatKind } from "../reference/chat-title-kinds";
import { createSampleChat, type SampleFrame } from "../sample/chat-host";
import {
  answerRecord,
  botMessage,
  paragraphs,
  personRecord,
  sampleUserId,
  toolCall,
  turnRecord,
} from "../sample/records";
import { chatStreams } from "../sample/chat-feed";
import { openSampleStream } from "../sample/host/streams";
import { nothingOpen } from "../sample/waits";
import { endChats, type ChatLine } from "../sessions";
import { openThread } from "../thread";

// The phone app has no `react-dom`; the web app's shares its React.
const { renderToStaticMarkup }: typeof import("react-dom/server") =
  await import("../../../../gui-app/node_modules/react-dom/server" as string);

const epicId = "task";
const asked = "Please finish the export.";

/** The person's last message, then `turns` of the bot answering its workers. */
function longRun(turns: number, bytes: number): readonly Message[] {
  const before = Array.from({ length: 30 }, (_, index) => {
    const at = 1_000 + index * 1_000;
    return [
      personRecord(`old-${index}`, at, paragraphs(`Question ${index}`)),
      turnRecord(`old-turn-${index}`, at + 1, at + 2, [
        botMessage(`old-said-${index}`, at + 2, `Answer ${index}`),
      ]),
    ];
  }).flat();
  const after = Array.from({ length: turns }, (_, index) => {
    const at = 100_000 + index * 1_000;
    return [
      answerRecord(`report-${index}`, at),
      turnRecord(`run-${index}`, at + 1, at + 9, [
        toolCall(`tool-${index}`, at + 2, "Read", "x".repeat(bytes)),
        botMessage(`said-${index}`, at + 8, `Part ${index} is done.`),
      ]),
    ];
  }).flat();
  return [
    ...before,
    personRecord("asked", 90_000, paragraphs(asked)),
    ...after,
  ];
}

const display = renderedMessagesDisplayContext(
  {
    profile: { userId: sampleUserId, userName: "", email: "" },
    collaborators: [],
    modelLabels: new Map(),
    modelReasoningLabels: new Map(),
    modelServiceTierLabels: new Map(),
  },
  () => null,
  null,
);

/** What the message list draws of `records`, through the hook it uses. */
function painter(chatId: string) {
  const view = new TranscriptView();
  const layout = new TranscriptItems();
  return (records: TranscriptRecords): ReadonlyArray<ListItem> => {
    let items: ReadonlyArray<ListItem> = [];
    function Drawn() {
      const rendered = useRenderedMessages(
        {
          ...records,
          epicId,
          ownerId: chatId,
          ownerKind: "chat",
          viewTabId: chatId,
        },
        display,
      );
      const { rows } = view.build({
        ...viewInput(rendered, true, null),
        window: records.window,
      });
      items = layout.build(rows, options(true, null), null);
      return null;
    }
    renderToStaticMarkup(createElement(Drawn));
    return items;
  };
}

const indexAfterMs = 3_000;
const rangeAfterMs = 1_500;
const waits = ({ kind }: SampleFrame) => {
  if (kind === "snapshot") return 0;
  return kind === "range" ? rangeAfterMs : indexAfterMs;
};

/** A computer whose index and older rows arrive long after its first read. */
function open(chatId: string, history: readonly Message[]) {
  const chat = createSampleChat({
    epicId,
    chatId,
    hostId: "sample",
    title: chatId,
    kind: "bot",
    createdAt: 1,
    history: () => history,
    reply: () => () => undefined,
    open: nothingOpen,
  });
  let again: () => void = () => undefined;
  const slow = {
    ...chat,
    attach: (viewer: Parameters<typeof chat.attach>[0]) => {
      const late = (frame: SampleFrame) =>
        void setTimeout(() => viewer(frame), waits(frame));
      viewers.set(viewer, late);
      again = () => void chat.attach(late);
      return chat.attach(late);
    },
    receive: (...[viewer, envelope]: Parameters<typeof chat.receive>) =>
      chat.receive(viewers.get(viewer) ?? viewer, envelope),
  };
  const viewers = new Map<
    Parameters<typeof chat.attach>[0],
    Parameters<typeof chat.attach>[0]
  >();
  const line: ChatLine = {
    hostId: "sample",
    servingHostId: "sample",
    userId: sampleUserId,
    scopeKey: "sample",
    openStream() {
      const wsStreamClient = openSampleStream({
        hostId: "sample",
        userId: sampleUserId,
        delayMs: 0,
        streams: chatStreams(() => slow),
      });
      return {
        wsStreamClient,
        close: () => wsStreamClient.close("chat-closed"),
      };
    },
    onAuthError: () => undefined,
    locateRow: (_epic, _chat, target) => Promise.resolve(chat.locate(target)),
  };
  nameChatKind(epicId, chatId, "bot");
  const thread = openThread(line, epicId, chatId, () => undefined);
  return {
    thread,
    /** Sends the first read once more, as after a dropped connection. */
    resend: () => again(),
  };
}

const bot = (item: ListItem) => item.kind === "reply";
/** How the person's last message is drawn. */
function askedIn(items: ReadonlyArray<ListItem>): string {
  const item = items.find(({ rowId }) => rowId === "asked");
  if (item?.kind === "placeholder") return `words: ${item.entry?.preview}`;
  return item?.kind ?? "missing";
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(async () => {
  endChats();
  await vi.runOnlyPendingTimersAsync();
  vi.useRealTimers();
});

it("shows the person's words while the first read holds only the bot's", async () => {
  const { thread, resend } = open("cut", longRun(40, 10_000));
  const paint = painter("cut");
  const now = () => thread.records.getSnapshot();
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  await wait(100);
  const first = paint(now());
  expect(now().messages.some(({ messageId }) => messageId === "asked")).toBe(
    false,
  );
  expect(first.some(bot)).toBe(true);
  // Every row above has its place, so the chat never seems to begin here.
  expect(first.filter(({ kind }) => kind === "placeholder")).toHaveLength(
    (now().window?.rowCount ?? 0) - now().messages.length,
  );

  await wait(indexAfterMs);
  expect(askedIn(paint(now()))).toBe(`words: ${asked}`);

  resend();
  const shown: string[] = [];
  const stop = thread.records.subscribe(() =>
    shown.push(askedIn(paint(now()))),
  );
  await wait(2 * indexAfterMs);
  stop();
  expect(new Set(shown)).toEqual(new Set([`words: ${asked}`]));

  const place = now().window?.skeleton.findIndex(
    (entry) => entry?.rowId === "asked",
  );
  assert(place !== undefined && place > 0);
  thread.session.store.getState().reportVisibleTranscriptRange({
    fromOrdinal: place - 3,
    toOrdinal: place + 3,
  });
  await wait(rangeAfterMs + 100);
  expect(askedIn(paint(now()))).toBe("person");
});

it("reads the last question when one turn is larger than the first read", async () => {
  const { thread } = open("huge", [
    ...longRun(2, 100).filter(({ messageId }) => messageId !== "asked"),
    personRecord("asked", 200_000, paragraphs(asked)),
    turnRecord("huge", 200_001, 200_009, [
      toolCall("big", 200_002, "Read", "x".repeat(300_000)),
      botMessage("said", 200_008, "Done."),
    ]),
  ]);
  const paint = painter("huge");
  await vi.advanceTimersByTimeAsync(100);
  expect(thread.records.getSnapshot().messages).toEqual([]);
  await vi.advanceTimersByTimeAsync(rangeAfterMs);
  const items = paint(thread.records.getSnapshot());
  expect(askedIn(items)).toBe("person");
  expect(items.some(bot)).toBe(true);
});
