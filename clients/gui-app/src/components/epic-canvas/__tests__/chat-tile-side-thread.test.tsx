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
  chatIsClassic,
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
      expect(request.forkSource).toBeUndefined();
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

const startFreshThread = vi.hoisted(() => vi.fn());

vi.mock("@/lib/bots-in-tasks/start-thread", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/bots-in-tasks/start-thread")>()),
  // A fresh thread is made by the bot's "+" path, which has its own suite;
  // here it is only asked for.
  startFreshThread,
}));

describe("/btw that is not a thread", () => {
  beforeEach(() => {
    startFreshThread.mockReset();
    chatIsClassic(true);
  });

  it("a bare /btw in a bot's chat opens a fresh thread of the bot and creates nothing", async () => {
    await mountSideChatTile("bot", 6, true);
    const composer = mountComposer(doc(COMMAND));

    composer.submit();

    expect(startFreshThread).toHaveBeenCalledWith(EPIC_ID, CHAT_ARTIFACT.id);
    expect(createChatCapture.calls).toEqual([]);
  });

  it("a bot the person may not write to says why, keeps the question and creates nothing", async () => {
    await mountSideChatTile("unlabelled", 6, true);
    nameBotUnchecked();
    const composer = mountComposer(TYPED);

    composer.submit();

    expect(toastTitles()).toEqual([
      "We couldn't finish checking this bot. It's read-only for now.",
    ]);
    expect(createChatCapture.calls).toEqual([]);
    expect(composer.editor.clears).toEqual([]);
  });

  it("a bot on a computer that cannot make threads is forked, with its history", async () => {
    await mountSideChatTile("bot", 5, true);
    const composer = mountComposer(TYPED);

    composer.submit();

    expect(createChatCapture.calls).toHaveLength(1);
    const { request } = createChatCapture.calls[0];
    expect(request.thread).toBeUndefined();
    expect(request.forkSource).toMatchObject({
      boundary: "latest",
      sourceChatId: CHAT_ARTIFACT.id,
    });
  });
});

it("keeps send callbacks across timestamp updates and forks /btw with the latest title and owner", async () => {
  const createChat = vi.fn(
    (_request: CreateChatMutationInput) =>
      new Promise<CreateChatResponseV12>(() => undefined),
  );
  createChatMutationTestState.mutateAsync = createChat;
  await mountSideChatTile("bot", 5, true);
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
    forkSource: { sourceOwnerUserId: "owner-2" },
  });
});

it("keeps the side-chat callback stable across rerenders and uses the current mutation", async () => {
  const firstMutation = vi.fn(
    (_request: CreateChatMutationInput) =>
      new Promise<CreateChatResponseV12>(() => undefined),
  );
  createChatMutationTestState.mutateAsync = firstMutation;

  const rerender = await mountSideChatTile("bot", 6, true);
  const initialCallback = submitCapture.onSideChat;
  expect(initialCallback).not.toBeNull();

  rerender();

  expect(submitCapture.onSideChat).toBe(initialCallback);

  const currentMutation = vi.fn(
    (_request: CreateChatMutationInput) =>
      new Promise<CreateChatResponseV12>(() => undefined),
  );
  createChatMutationTestState.mutateAsync = currentMutation;

  rerender();
  mountComposer(TYPED).submit();

  expect(firstMutation).not.toHaveBeenCalled();
  expect(currentMutation).toHaveBeenCalledOnce();
});
