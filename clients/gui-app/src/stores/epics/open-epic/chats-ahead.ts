import type { ChatOpeningTranscriptFrame } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { OpenChatRows } from "@/providers/open-chat-rows-context";
import {
  namesTaskEnd,
  type OpeningTakenBack,
} from "@/stores/chats/opening-taken-back";
import type { OpeningTaskChats } from "@/stores/chats/opening-transcript";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { chatRetractionReason } from "@/stores/epics/open-epic/chat-retraction";
import { chatRecordsSlice } from "@/stores/epics/open-epic/projection-helpers";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ChatsSlice } from "@/stores/epics/open-epic/types";

/**
 * All of a task's chats as its computer had them saved, brought by the stream
 * of one of its chats while the cloud is still asked about the task
 * (`chat.subscribe@1.75`).
 */
export type ChatRowsAhead = ChatOpeningTranscriptFrame["taskChats"];

/** What `make` gives of each thing it is asked about, kept with that thing. */
function keepEach<Input extends object, Result>(
  make: (input: Input) => Result,
): (input: Input) => Result {
  const made = new WeakMap<Input, { readonly result: Result }>();
  return (input) => {
    const kept = made.get(input) ?? { result: make(input) };
    made.set(input, kept);
    return kept.result;
  };
}

/** `ahead` among the chats the task holds, without those it took back. */
function chatsWith(
  ahead: ChatsSlice,
  chats: ChatsSlice,
  chatRetractions: OpenEpicState["chatRetractions"],
): ChatsSlice {
  const added = ahead.allIds.filter((chatId) => {
    if (Object.hasOwn(chats.byId, chatId)) return false;
    const { hostId, userId } = ahead.byId[chatId];
    return (
      hostId === null ||
      chatRetractionReason(
        { chats, chatRetractions },
        { chatId, hostId, ownerUserId: userId },
      ) === null
    );
  });
  if (added.length === 0) return chats;
  return {
    byId: {
      ...Object.fromEntries(added.map((id) => [id, ahead.byId[id]])),
      ...chats.byId,
    },
    allIds: [...added, ...chats.allIds],
  };
}

function readerOf(
  rows: ChatRowsAhead,
  viewerUserId: string,
  areAll: boolean,
): OpenChatRows {
  const ahead = chatRecordsSlice(rows, viewerUserId, viewerUserId);
  const starters = Object.fromEntries(
    rows.flatMap((row) =>
      row.starterUserId === undefined
        ? []
        : [
            [
              chatRecordKey(row.ownerUserId, row.originHostId, row.chatId),
              row.starterUserId,
            ],
          ],
    ),
  );
  const readChats = keepEach((chats: ChatsSlice) =>
    keepEach((retractions: OpenEpicState["chatRetractions"]) =>
      chatsWith(ahead, chats, retractions),
    ),
  );
  const readStarters = keepEach(
    (held: OpenEpicState["chatRecordStarters"]) => ({ ...starters, ...held }),
  );
  return {
    aheadOfList: true,
    // The panel reads the task, and a tile its own view of it.
    read: keepEach((state: OpenEpicState) =>
      state.chatRecordListAuthoritative || state.chatRecordListFailed
        ? state
        : {
            ...state,
            chats: readChats(state.chats)(state.chatRetractions),
            chatRecordStarters: readStarters(state.chatRecordStarters),
            chatRecordListAuthoritative: areAll,
          },
    ),
  };
}

const readers = new WeakMap<ChatRowsAhead, OpenChatRows>();

/**
 * The task with `rows` among its chats, for what is drawn until its own list of
 * them is in. `areAll`: as that list will leave it if these are all it has to
 * say, which a computer sends only where it knows of all of them. `null` where
 * one of them is not `viewerUserId`'s on `hostId`: then they are no answer for
 * this task here.
 */
export function chatsAheadOf(
  rows: ChatRowsAhead,
  areAll: boolean,
  viewerUserId: string | null,
  hostId: string,
): OpenChatRows | null {
  if (
    viewerUserId === null ||
    rows.some(
      (row) => row.ownerUserId !== viewerUserId || row.originHostId !== hostId,
    )
  ) {
    return null;
  }
  const held = readers.get(rows);
  if (held !== undefined) return held;
  const reader = readerOf(rows, viewerUserId, areAll);
  readers.set(rows, reader);
  return reader;
}

/** `state` as the task's chats are drawn, for what draws them. */
export function taskAsDrawn(state: OpenEpicState): OpenEpicState {
  return state.chatsAhead?.at(0)?.read(state) ?? state;
}

/** Whether that differs from the task itself: its own list is not in yet. */
export function drawsChatsAhead(
  state: Pick<OpenEpicState, "chatsAhead">,
): boolean {
  return state.chatsAhead !== null && state.chatsAhead.length > 0;
}

/** The stream that brought chats ahead of the task's list. */
export interface ChatsAheadSource {
  /** Its computer's last word on them, or that the stream itself has gone. */
  readonly word: () => OpeningTaskChats["word"] | OpeningTakenBack | "lost";
  /** Tells of every moment at which that word may have changed. */
  readonly subscribe: (listener: () => void) => () => void;
}

type AheadOfList = Pick<
  OpenEpicState,
  "chatsAhead" | "aheadTakenBack" | "aloneInTask"
>;

interface ChatsAheadHolder {
  /**
   * Shows `ahead`, while `source` says `open`, after those shown already. They
   * go when their stream is lost, and all that is shown goes, with none after
   * it, when any stream's computer ends its own. What it or another one then
   * says of the task's end is still taken, also where the list had answered
   * before: the chat's text stands on that word alone.
   */
  readonly show: (ahead: OpenChatRows, source: ChatsAheadSource) => void;
  /**
   * Whether a computer that was refused the task asks why, while its chats are
   * still shown.
   */
  readonly isQuestioned: () => boolean;
  /**
   * Takes them away, and none any more: the task's list has answered, and says
   * itself what there is.
   */
  readonly settle: () => void;
  /**
   * {@link settle} for a list that has failed: with it nothing says any more
   * that the viewer is alone in the task.
   */
  readonly fail: () => void;
  /**
   * Takes them away, and none any more, with what their streams say: the task
   * or its viewer has gone, and with them all that was drawn ahead of the list.
   */
  readonly close: () => void;
}

/** Holds {@link AheadOfList}. `onAnswered`: nothing is asked of it any more. */
export function createChatsAhead(
  read: () => AheadOfList,
  write: (next: AheadOfList) => void,
  onAnswered: () => void,
): ChatsAheadHolder {
  const sources = new Map<
    OpenChatRows,
    {
      readonly word: ChatsAheadSource["word"];
      readonly stop: () => void;
      /** Its chats were shown, before the list had answered. */
      readonly wasShown: boolean;
    }
  >();
  let isTakenBack = false;
  let hasListFailed = false;
  let isClosed = false;
  const saysAny = (word: OpeningTaskChats["word"]): boolean =>
    [...sources.values()].some((source) => source.word() === word);
  const saysAlone = (): boolean =>
    !isTakenBack &&
    !hasListFailed &&
    [...sources.values()].some(
      (source) => source.wasShown && source.word() === "open",
    );
  const update = (next: Omit<AheadOfList, "aloneInTask">): void => {
    const held = read();
    const aloneInTask = saysAlone();
    if (
      held.chatsAhead !== next.chatsAhead ||
      held.aheadTakenBack !== next.aheadTakenBack ||
      held.aloneInTask !== aloneInTask
    )
      write({ ...next, aloneInTask });
  };
  const forgetSources = (): void => {
    sources.forEach((source) => source.stop());
    sources.clear();
  };
  const settle = (): void => {
    const { aheadTakenBack } = read();
    update({
      chatsAhead: null,
      aheadTakenBack: namesTaskEnd(aheadTakenBack) ? aheadTakenBack : null,
    });
  };
  return {
    show(ahead, source) {
      const { chatsAhead, aheadTakenBack } = read();
      if (isClosed || sources.has(ahead) || source.word() !== "open") return;
      let wasQuestioned = false;
      const hear = (): void => {
        const { chatsAhead: shown, aheadTakenBack } = read();
        const word = source.word();
        if (word === "open" || word === "frozen" || word === "questioned") {
          update({ chatsAhead: shown, aheadTakenBack });
          return;
        }
        stop();
        sources.delete(ahead);
        if (word !== "lost" && (shown !== null || namesTaskEnd(word))) {
          isTakenBack = true;
          update({
            chatsAhead: null,
            aheadTakenBack: namesTaskEnd(aheadTakenBack)
              ? aheadTakenBack
              : word,
          });
          return;
        }
        update({
          chatsAhead: shown?.filter((other) => other !== ahead) ?? null,
          aheadTakenBack,
        });
      };
      const stop = source.subscribe(() => {
        hear();
        const isQuestioned = source.word() === "questioned";
        if (wasQuestioned && !isQuestioned && !saysAny("questioned"))
          onAnswered();
        wasQuestioned = isQuestioned;
      });
      const wasShown = chatsAhead !== null;
      sources.set(ahead, { word: source.word, stop, wasShown });
      if (wasShown)
        update({ chatsAhead: [...chatsAhead, ahead], aheadTakenBack });
    },
    isQuestioned: () => saysAny("questioned"),
    settle,
    fail() {
      hasListFailed = true;
      settle();
    },
    close() {
      isClosed = true;
      const held = read();
      forgetSources();
      update({
        chatsAhead: null,
        aheadTakenBack:
          held.aheadTakenBack ?? (drawsChatsAhead(held) ? "ended" : null),
      });
    },
  };
}
