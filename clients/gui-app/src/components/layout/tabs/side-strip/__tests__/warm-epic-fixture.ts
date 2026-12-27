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
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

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
