/**
 * A task this window holds a session for, built the way
 * `side-tab-hover-card.test.tsx` builds one: a real open-epic store registered
 * in the real registry, its chats as the projection the strip names agents from.
 */
import { act } from "@testing-library/react";
import {
  __getOpenEpicRegistryForTests,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import {
  openStoreForTest,
  openStoreForTestAtHost,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { OpeningTaskChats } from "@/stores/chats/opening-transcript";
import {
  chatsAheadOf,
  type ChatRowsAhead,
} from "@/stores/epics/open-epic/chats-ahead";
import {
  chatRowAhead,
  listChatRecords,
  listedChatRecord,
  silentLaneFactories,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { createStore } from "zustand/vanilla";

export function chatProjection(
  id: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return {
    id,
    title: "Chat",
    parentId: null,
    parentKind:
      overrides.parentId === undefined || overrides.parentId === null
        ? "none"
        : "chat",
    createdAt: 0,
    updatedAt: 0,
    userId: null,
    ownedByViewer: true,
    hostId: "host-a",
    isTitleEditedByUser: false,
    docResident: false,
    pendingMove: false,
    archivedAt: null,
    settings: null,
    ...overrides,
  };
}

const handles: OpenedStoreForTest[] = [];

/** Registers a session for `epicId` holding `chats`. */
export function warmEpic(
  epicId: string,
  chats: ReadonlyArray<ChatProjection>,
): void {
  registerWarmEpic(
    openStoreForTest({
      epicId,
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    }),
    epicId,
    chats,
  );
}

/** Registers a warm task at its tab host, keeping chat hosts independent. */
export function warmEpicAtHost(
  epicId: string,
  chats: ReadonlyArray<ChatProjection>,
  hostId: string,
): void {
  registerWarmEpic(
    openStoreForTestAtHost(
      {
        epicId,
        userId: null,
        factories: silentLaneFactories(),
        writeCommand: null,
      },
      hostId,
    ),
    epicId,
    chats,
  );
}

function registerWarmEpic(
  handle: OpenedStoreForTest,
  epicId: string,
  chats: ReadonlyArray<ChatProjection>,
): void {
  handles.push(handle);
  handle.store.setState({
    chats: {
      allIds: chats.map((chat) => chat.id),
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
    },
  });
  act(() => {
    __getOpenEpicRegistryForTests().acquire(epicId, () => handle);
  });
}

/** A bot of "viewer"'s on "host-a", or as `patch` has it, for {@link warmEpicAhead}. */
export function rowAhead(
  chatId: string,
  patch: Partial<ChatRowsAhead[number]>,
): ChatRowsAhead[number] {
  return chatRowAhead(
    listedChatRecord({
      chatId,
      title: `The ${chatId}`,
      parentChatId: null,
      ownerUserId: "viewer",
      originHostId: "host-a",
      docResident: false,
    }),
    patch,
  );
}

/**
 * Registers a session for `epicId` that draws `rows`, all of one person's and
 * of one computer's, ahead of its own list of them. The streams of two of its
 * chats bring them, and the second one goes on saying that they stand.
 */
export function warmEpicAhead(
  epicId: string,
  rows: ChatRowsAhead,
): {
  /** The computer's word on `rows` by the first stream. */
  readonly say: (word: OpeningTaskChats["word"]) => void;
  /** The task's own list, saying the same. */
  readonly listed: () => void;
} {
  warmEpic(epicId, []);
  const handle = handles.find((opened) => opened.epicId === epicId);
  const [{ ownerUserId, originHostId }] = rows;
  if (handle === undefined) throw new Error(`${epicId} is not warm`);
  const [first] = [rows, [...rows]].map((brought) => {
    const ahead = chatsAheadOf(brought, true, ownerUserId, originHostId);
    if (ahead === null) throw new Error("the rows are of one person");
    const stream = createStore<OpeningTaskChats["word"]>(() => "open");
    act(() => {
      handle.store.getState().showChatsAhead(ahead, {
        word: stream.getState,
        subscribe: stream.subscribe,
      });
    });
    return stream;
  });
  return {
    say: (word) => {
      act(() => {
        first.setState(word, true);
      });
    },
    listed: () => {
      act(() => {
        listChatRecords(handle, rows);
      });
    },
  };
}

/** Replaces one chat of a task `warmEpic` registered, as its session would. */
export function updateWarmEpicChat(epicId: string, chat: ChatProjection): void {
  const handle = handles.find((opened) => opened.epicId === epicId);
  if (handle === undefined) throw new Error(`${epicId} is not warm`);
  act(() => {
    handle.store.setState((state) => ({
      chats: {
        ...state.chats,
        byId: { ...state.chats.byId, [chat.id]: chat },
      },
    }));
  });
}

/** Gives a task `warmEpic` registered its live title, as its session holds it. */
export function titleWarmEpic(epicId: string, title: string): void {
  const handle = handles.find((opened) => opened.epicId === epicId);
  if (handle === undefined) throw new Error(`${epicId} is not warm`);
  act(() => {
    handle.store.setState((state) => ({ epic: { ...state.epic, title } }));
  });
}

/** Has the task's records name `owners` for the chat at an address. */
export function holdChatRecordRefs(
  epicId: string,
  chatId: string,
  hostId: string,
  owners: ReadonlyArray<string>,
): void {
  const handle = getOpenEpicRegistry().peek(epicId);
  if (handle === null) throw new Error(`${epicId} is not open`);
  handle.store.setState((state) => ({
    chatRecordRefs: {
      ...state.chatRecordRefs,
      byKey: Object.fromEntries(
        owners.map((ownerUserId) => [
          ownerUserId,
          {
            chatId,
            hostId,
            ownerUserId,
            ownerEpoch: 0,
            title: "Shared chat",
            publicId: null,
            pendingMove: false,
            listedHarnessId: null,
            runSettingsSummary: null,
            deltaSeq: null,
          },
        ]),
      ),
    },
  }));
}

/** Drops every session `warmEpic` registered. */
export function coolAllEpics(): void {
  __getOpenEpicRegistryForTests().disposeAll();
  for (const handle of handles) handle.dispose();
  handles.length = 0;
}
