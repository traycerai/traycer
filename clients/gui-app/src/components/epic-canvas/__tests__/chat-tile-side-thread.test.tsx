import "./chat-tile-queue-edit-stubs";
import { act } from "@testing-library/react";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { CreateChatResponseV12 } from "@traycer/protocol/host/epic/unary-schemas";
import type { CreateChatMutationInput } from "@/hooks/epic/use-epic-chat-mutations";
import {
  createChatCapture,
  createChatMutationTestState,
  submitCapture,
} from "./chat-tile-queue-edit-captures";
import {
  CHAT_ARTIFACT,
  EPIC_ID,
  PROJECT_PATH,
  chatHarness,
  chatIsClassic,
  hostState,
  toastTitles,
  cleanUpQueueEditTileTest,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  BOT_ID,
  doc,
  mountComposer,
  mountSideChatTile,
  nameBotUnchecked,
} from "./chat-tile-side-chat-support";
import { findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

const MENTION: JsonContent = {
  type: "mention",
  attrs: {
    contextType: "file",
    path: "src/app.tsx",
    relPath: "src/app.tsx",
    pathKind: "file",
  },
};
const IMAGE: JsonContent = {
  type: "imageAttachment",
  attrs: {
    id: "image-1",
    fileName: "shot.png",
    mimeType: "image/png",
    size: 4,
    b64content: "AQIDBA==",
    hash: "hash-of-shot",
  },
};
const COMMAND: JsonContent = {
  type: "slashCommand",
  attrs: { commandName: "btw" },
};
const QUESTION_TEXT: JsonContent = { type: "text", text: " why is " };

/** What the composer holds for the question: the command chip, a space, then the question. */
const TYPED = doc(COMMAND, QUESTION_TEXT, MENTION, IMAGE);

beforeEach(() => {
  resetQueueEditTileTest();
});
afterEach(() => {
  resetNegotiatedManifests();
  cleanUpQueueEditTileTest();
});

const SKINS = [
  ["classic", true],
  ["bots view", false],
] as const;

describe.each(SKINS)("/btw in the %s skin", (_skin, classic) => {
  it.each(["bot", "thread"] as const)(
    "in a %s's chat creates one thread of the bot with the question as its first message, and opens it in the threads pane",
    async (kind) => {
      await mountSideChatTile(kind, 6, classic);
      const composer = mountComposer(TYPED);

      composer.submit();

      expect(createChatCapture.calls).toHaveLength(1);
      const { request } = createChatCapture.calls[0];
      const botChatId = kind === "bot" ? CHAT_ARTIFACT.id : BOT_ID;
      expect(request.parentId).toBe(botChatId);
      expect(request.thread).toEqual({
        botChatId,
        anchorMessageId: null,
        anchorAt: null,
      });
      // The thread is also a fork of the chat it was asked in, working in the
      // folders that chat's composer shows.
      expect(request.title).toBe("BTW - why is @src/app.tsx");
      expect(request.forkSource).toMatchObject({
        boundary: "latest",
        sourceChatId: CHAT_ARTIFACT.id,
      });
      expect(
        request.worktreeIntent?.entries.map((entry) => entry.workspacePath),
      ).toEqual([PROJECT_PATH]);
      expect(request.workspaceMode).toBe("inherit");
      expect(request.initialMessage?.content).toEqual(
        doc({ type: "text", text: "why is " }, MENTION, IMAGE),
      );

      const canvas = Object.values(
        useEpicCanvasStore.getState().canvasByTabId,
      )[0];
      if (canvas === undefined) throw new Error("expected the task's canvas");
      const threadsPane = findPaneByRole(canvas.root, "threads");
      const tabs = threadsPane?.tabInstanceIds.map(
        (instanceId) => canvas.tilesByInstanceId[instanceId]?.id,
      );
      expect(tabs).toContain(request.chatId);
    },
  );
});

const openForkedThread = vi.hoisted(() => vi.fn());

vi.mock("@/lib/bots-in-tasks/start-thread", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/bots-in-tasks/start-thread")>()),
  // Opening the made thread has its own suite; here it is only asked for.
  openForkedThread,
}));

describe("/btw in a bot's or a thread's chat, one case each", () => {
  beforeEach(() => {
    openForkedThread.mockReset();
    chatIsClassic(true);
  });

  it("a bare /btw in a bot's chat forks the bot into a thread with no first message, and opens it once made", async () => {
    await mountSideChatTile("bot", 6, true);
    const composer = mountComposer(doc(COMMAND));

    composer.submit();

    expect(createChatCapture.calls).toHaveLength(1);
    const { request, reply } = createChatCapture.calls[0];
    expect(request.initialMessage).toBeNull();
    expect(request.thread).toEqual({
      botChatId: CHAT_ARTIFACT.id,
      anchorMessageId: null,
      anchorAt: null,
    });
    expect(request.forkSource).toMatchObject({
      boundary: "latest",
      sourceChatId: CHAT_ARTIFACT.id,
    });
    expect(openForkedThread).not.toHaveBeenCalled();

    await act(async () => {
      reply.resolve({ chatId: "made-thread" });
      await reply.promise;
    });
    await composer.settled();

    expect(openForkedThread).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: EPIC_ID,
        chatId: "made-thread",
        name: request.title,
      }),
    );
  });

  it("a thread that runs with no folder is forked with no folder, not into its bot's", async () => {
    hostState.folderless = true;
    await mountSideChatTile("thread", 6, true);
    const composer = mountComposer(TYPED);

    composer.submit();

    const { request } = createChatCapture.calls[0];
    expect(request.worktreeIntent).toEqual({ entries: [] });
    expect(request.workspaceMode).toBe("folderless");
  });

  it.each([
    ["unlabelled", 6],
    ["bot", 5],
    ["agent", 5],
  ] as const)(
    "forks a %s chat with its history at epic.createChat@1.%s",
    async (kind, minor) => {
      await mountSideChatTile(kind, minor, true);
      if (kind === "unlabelled") nameBotUnchecked();

      mountComposer(TYPED).submit();

      expect(toastTitles()).toEqual([]);
      expect(createChatCapture.calls).toHaveLength(1);
      const { request } = createChatCapture.calls[0];
      expect(request.thread).toBeUndefined();
      expect(request.forkSource).toMatchObject({
        boundary: "latest",
        sourceChatId: CHAT_ARTIFACT.id,
      });
    },
  );
});

it("keeps send callbacks across timestamp updates and starts /btw with the latest owner", async () => {
  const createChat = vi.fn(
    (_request: CreateChatMutationInput) =>
      new Promise<CreateChatResponseV12>(() => undefined),
  );
  createChatMutationTestState.mutateAsync = createChat;
  await mountSideChatTile("bot", 6, true);
  const session = __getChatSessionRegistryForTests().peek(
    EPIC_ID,
    CHAT_ARTIFACT.id,
    CHAT_ARTIFACT.hostId,
  );
  if (session === null) throw new Error("expected chat session");
  const chat = session.store.getState().chat;
  if (chat === null) throw new Error("expected loaded chat");
  const { onSubmitMessage, onSideChat } = submitCapture;
  expect(onSubmitMessage).not.toBeNull();
  expect(onSideChat).not.toBeNull();

  const updated = { ...chat, updatedAt: chat.updatedAt + 1 };
  act(() => session.store.setState({ chat: updated }));
  expect(submitCapture.onSubmitMessage).toBe(onSubmitMessage);
  expect(submitCapture.onSideChat).toBe(onSideChat);

  const renamed = { ...updated, title: "Renamed" };
  act(() => session.store.setState({ chat: renamed }));
  expect(submitCapture.onSubmitMessage).not.toBe(onSubmitMessage);
  expect(submitCapture.onSideChat).not.toBe(onSideChat);

  act(() =>
    session.store.setState({ chat: { ...renamed, userId: "owner-2" } }),
  );
  mountComposer(doc(COMMAND)).submit();

  expect(createChat).toHaveBeenCalledOnce();
  expect(createChat.mock.calls[0][0]).toMatchObject({
    title: "BTW - Renamed",
    thread: { botChatId: CHAT_ARTIFACT.id },
    forkSource: { sourceOwnerUserId: "owner-2" },
  });
});

/** Draws the tile twice, with its chat as it was. */
function dropAndRestoreConnection(): void {
  const { onConnectionStatus } = chatHarness.callbacks();
  act(() => onConnectionStatus("reconnecting", null, null, null));
  act(() => onConnectionStatus("open", null, null, null));
}

it("keeps the side-chat callback stable across draws of the tile and uses the current mutation", async () => {
  const firstMutation = vi.fn(
    (_request: CreateChatMutationInput) =>
      new Promise<CreateChatResponseV12>(() => undefined),
  );
  createChatMutationTestState.mutateAsync = firstMutation;

  await mountSideChatTile("bot", 6, true);
  const initialCallback = submitCapture.onSideChat;
  expect(initialCallback).not.toBeNull();

  dropAndRestoreConnection();

  expect(submitCapture.onSideChat).toBe(initialCallback);

  const currentMutation = vi.fn(
    (_request: CreateChatMutationInput) =>
      new Promise<CreateChatResponseV12>(() => undefined),
  );
  createChatMutationTestState.mutateAsync = currentMutation;

  dropAndRestoreConnection();
  mountComposer(TYPED).submit();

  expect(firstMutation).not.toHaveBeenCalled();
  expect(currentMutation).toHaveBeenCalledOnce();
});
