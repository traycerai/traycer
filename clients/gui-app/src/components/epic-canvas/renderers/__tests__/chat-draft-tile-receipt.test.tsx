import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as firstSend from "@/lib/bots-in-tasks/first-send";
import { ChatDraftTile } from "@/components/epic-canvas/renderers/chat-draft-tile";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { typed } from "@/lib/drafts/__tests__/draft-listing-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatDraftTileRef } from "@/stores/epics/canvas/types";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  changeChatDraft,
  createChatDraft,
  readChatDraft,
  useChatDrafts,
} from "@/stores/task-bots/chat-draft-store";

/**
 * A draft tab whose first Send was confirmed turns, in place, into the chat
 * the computer says took the message (its receipt's `destination`), once that
 * chat's row is here and the viewer may write to it. The canvas, the draft
 * store and the task's store are real; a confirmed draft draws no editor.
 */

const USER = "user-receipt";
const EPIC = "epic-receipt";
const HOST = "host-receipt";
const BOT = "bot-receipt";
const WINNER = "winner-thread";

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER, userName: USER, email: `${USER}@test.dev` },
      { userId: USER, username: USER },
      [],
    );
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useChatDrafts.setState(new Map(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

function row(id: string, overrides: Partial<ChatProjection>) {
  return chatProjection(id, {
    hostId: HOST,
    userId: USER,
    ownedByViewer: true,
    ...overrides,
  });
}

async function mountConfirmed(
  destination: string | null,
  rows: ChatProjection[],
) {
  const draft = await createChatDraft({
    userId: USER,
    epicId: EPIC,
    hostId: HOST,
    thread: { botChatId: BOT, anchorMessageId: null, anchorAt: null },
    fork: null,
  });
  await changeChatDraft(draft, (current) => ({
    ...current,
    destination: destination ?? draft.chatId,
  }));
  warmEpic(EPIC, rows);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC);
  if (handle === null) throw new Error("the task is not warm");
  handleHostIds.set(handle, HOST);
  const canvas = useEpicCanvasStore.getState();
  const tabId = canvas.openEpicTab(EPIC, "Task");
  const ref: ChatDraftTileRef = {
    type: "chat-draft",
    id: draft.id,
    instanceId: `instance-${draft.id}`,
    hostId: HOST,
    name: "New thread",
  };
  canvas.openTileInTab(tabId, ref);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EpicSessionContext value={handle}>
        <TabHostContext value={HOST}>
          <ChatDraftTile node={ref} epicId={EPIC} isActive />
        </TabHostContext>
      </EpicSessionContext>
    </QueryClientProvider>,
  );
  return { draft, tabId, handle };
}

/** The task canvas's tiles, whatever instance ids the switch gave them. */
function tilesOf(tabId: string) {
  return Object.values(
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ?? {},
  );
}

describe("a confirmed chat draft tab", () => {
  it("offers Retry when receipt settlement fails and finishes the recorded receipt without sending again", async () => {
    const { draft } = await mountConfirmed(null, [
      row(BOT, { chatKind: "bot", title: "Builder" }),
    ]);
    await screen.findByText("Opening conversation…");
    const settle = vi
      .spyOn(firstSend, "finishRecordedReceipt")
      .mockRejectedValueOnce(
        new Error("receipt settlement could not be saved"),
      );
    const send = vi.spyOn(firstSend, "sendChatDraft");
    try {
      await act(async () => {
        await changeChatDraft(draft, (current) => ({
          ...current,
          pendingBodySettlement: { mismatch: null },
        }));
      });
      const retry = await screen.findByRole("button", { name: "Retry" });
      expect(
        useChatDrafts.getState().get(draft.id)?.pendingBodySettlement,
      ).toBeDefined();
      fireEvent.click(retry);

      await screen.findByText("Opening conversation…");
      expect(
        (await readChatDraft(USER, draft.id))?.pendingBodySettlement,
      ).toBeUndefined();
      expect(settle).toHaveBeenCalledTimes(2);
      expect(send).not.toHaveBeenCalled();
    } finally {
      settle.mockRestore();
      send.mockRestore();
    }
  });

  it("keeps follow-up typing ordinary while the confirmed chat is still arriving", async () => {
    const { draft, handle, tabId } = await mountConfirmed(null, [
      row(BOT, { chatKind: "bot", title: "Builder" }),
    ]);
    await screen.findByText("Opening conversation…");
    const address = { epicId: EPIC, chatId: draft.chatId };
    const content = typed("ordinary follow-up");
    act(() => {
      useComposerDraftStore.getState().setSnapshot(address, content, null);
    });
    const followUp = readComposerDraftSnapshot(address);
    expect(followUp).toMatchObject({ content, opening: null });
    expect(followUp.draftId).toBeTruthy();
    act(() => {
      handle.store.setState((state) => ({
        chats: {
          allIds: [...state.chats.allIds, draft.chatId],
          byId: {
            ...state.chats.byId,
            [draft.chatId]: row(draft.chatId, {
              chatKind: "thread",
              threadOf: BOT,
              parentId: BOT,
            }),
          },
        },
      }));
    });
    await waitFor(() => {
      expect(tilesOf(tabId)).toEqual([
        expect.objectContaining({ type: "chat", id: draft.chatId }),
      ]);
    });
    expect(readComposerDraftSnapshot(address)).toMatchObject({
      draftId: followUp.draftId,
      content,
      opening: null,
    });
  });

  it("turns into the winning chat's tab and deletes the draft once the chat's row is here", async () => {
    const { draft, tabId } = await mountConfirmed(WINNER, [
      row(BOT, { chatKind: "bot", title: "Builder" }),
      row(WINNER, {
        chatKind: "thread",
        threadOf: BOT,
        parentId: BOT,
        title: "Caching",
      }),
    ]);

    await waitFor(() => {
      expect(tilesOf(tabId)).toEqual([
        expect.objectContaining({ type: "chat", id: WINNER, name: "Caching" }),
      ]);
    });
    await waitFor(async () => {
      expect(await readChatDraft(USER, draft.id)).toBeUndefined();
    });
  });

  it("names the winner New thread when its title is empty", async () => {
    const { tabId } = await mountConfirmed(WINNER, [
      row(BOT, { chatKind: "bot", title: "Builder" }),
      row(WINNER, {
        chatKind: "thread",
        threadOf: BOT,
        parentId: BOT,
        title: "",
      }),
    ]);

    await waitFor(() => {
      expect(tilesOf(tabId)).toEqual([
        expect.objectContaining({
          type: "chat",
          id: WINNER,
          name: "New thread",
        }),
      ]);
    });
  });

  it("waits as a draft tab, with the draft kept, until the winner's row arrives, then switches", async () => {
    const { draft, tabId, handle } = await mountConfirmed(WINNER, [
      row(BOT, { chatKind: "bot", title: "Builder" }),
    ]);

    await screen.findByText("Opening conversation…");
    expect(tilesOf(tabId)).toEqual([
      expect.objectContaining({ type: "chat-draft", id: draft.id }),
    ]);
    expect(await readChatDraft(USER, draft.id)).toBeDefined();

    act(() => {
      handle.store.setState((state) => ({
        chats: {
          allIds: [...state.chats.allIds, WINNER],
          byId: {
            ...state.chats.byId,
            [WINNER]: row(WINNER, {
              chatKind: "thread",
              threadOf: BOT,
              parentId: BOT,
              title: "Arrived",
            }),
          },
        },
      }));
    });

    await waitFor(() => {
      expect(tilesOf(tabId)).toEqual([
        expect.objectContaining({ type: "chat", id: WINNER }),
      ]);
    });
  });

  it("does not switch to a winner another account owns, and keeps the draft", async () => {
    const { draft, tabId } = await mountConfirmed(WINNER, [
      row(BOT, { chatKind: "bot", title: "Builder" }),
      row(WINNER, {
        chatKind: "thread",
        threadOf: BOT,
        parentId: BOT,
        ownedByViewer: false,
        userId: "someone-else",
      }),
    ]);

    await screen.findByText("Opening conversation…");
    expect(tilesOf(tabId)).toEqual([
      expect.objectContaining({ type: "chat-draft" }),
    ]);
    expect(await readChatDraft(USER, draft.id)).toBeDefined();
  });

  it("does not switch to a winner that is archived, and keeps the draft", async () => {
    const { draft, tabId } = await mountConfirmed(WINNER, [
      row(BOT, { chatKind: "bot", title: "Builder" }),
      row(WINNER, {
        chatKind: "thread",
        threadOf: BOT,
        parentId: BOT,
        archivedAt: 1,
      }),
    ]);

    await screen.findByText("Opening conversation…");
    expect(tilesOf(tabId)).toEqual([
      expect.objectContaining({ type: "chat-draft" }),
    ]);
    expect(await readChatDraft(USER, draft.id)).toBeDefined();
  });

  it("shows the host's reason instead, still as a draft tab, when the draft carries an issue", async () => {
    const { draft, tabId } = await mountConfirmed(WINNER, [
      row(BOT, { chatKind: "bot", title: "Builder" }),
    ]);
    await act(async () => {
      await changeChatDraft(draft, (current) => ({
        ...current,
        issue: {
          message:
            "Your message was sent. Your later edit is still here, unsent.",
          retryable: false,
          code: "unsent",
        },
      }));
    });

    await screen.findByText(
      "Your message was sent. Your later edit is still here, unsent.",
    );
    expect(tilesOf(tabId)).toEqual([
      expect.objectContaining({ type: "chat-draft" }),
    ]);
  });
});
