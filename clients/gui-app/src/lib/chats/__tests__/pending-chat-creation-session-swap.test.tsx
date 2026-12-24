/**
 * A chat created on a task shows as a "creating…" row held by the mounted
 * session's store. The registry swaps that session for a successor in place
 * when a task is re-pointed, and the successor is a different store. A swap
 * carries the creations the outgoing worker answers a read with, as the
 * session controller does. The registry, both stores and their runtime workers
 * are real; the tile navigation and the host id are the only stubs.
 */
import { createElement, useSyncExternalStore, type ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  beginPendingChatCreation,
  clearPendingChatCreation,
  type PendingChatCreation,
} from "@/lib/chats/pending-chat-creations";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import {
  chatListRow,
  mountEpicSession,
  openLoadedEpicSessionAtHost,
  openLoadedQueuedEpicSession,
  replaceMountedEpicSession,
  replaceMountedEpicSessionCarryingChats,
} from "@/lib/registries/test-support/epic-session-swap-test-support";
import { useInitialChatHandoff } from "@/components/epic-canvas/hooks/use-initial-chat-handoff";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-pending-chat-swap";
const TAB_ID = "tab-pending-chat-swap";
const USER_ID = "user-a";
const OLD_HOST = "host-old";
const NEW_HOST = "host-new";
const CHAT_BEFORE = "chat-begun-before-swap";
const CHAT_AFTER = "chat-begun-after-swap";
const CHAT_SERVED = "chat-served-before-swap";
const CHAT_A = "chat-a";
const CHAT_B = "chat-b";
const CHAT_RETRACTED = "chat-retracted-before-swap";
const ENVIRONMENT_OWNER = "environment-1";
const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", () => ({
  useCanvasHostId: () => "host-old",
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: () => null }),
}));

function pending(chatId: string): PendingChatCreation {
  return {
    chatId,
    hostId: OLD_HOST,
    parentChatId: null,
    title: "",
    ownerUserId: USER_ID,
    // The harness the create stated, which `chatListRow`'s record states too.
    harnessId: "claude",
  };
}

function signedInAs(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

function mountedChatIds(handle: OpenedStoreForTest): string[] {
  return handle.store.getState().chats.allIds.slice().sort();
}

/** The successor's first list answer, which retires the rows carried provisionally. */
async function answerFirstChatList(handle: OpenedStoreForTest): Promise<void> {
  await act(async () => {
    handle.store.getState().applyChatRecords([], null);
    await handle.flush();
  });
}

function chatCreatedAt(handle: OpenedStoreForTest, chatId: string): number {
  return handle.store.getState().chats.byId[chatId].createdAt;
}

/** Provides whatever session the registry has mounted, as the real provider does. */
function FollowMountedSession(props: { readonly children: ReactNode }) {
  const registry = __getOpenEpicRegistryForTests();
  const handle = useSyncExternalStore(
    (listener) => registry.subscribe(listener),
    () => registry.peek(EPIC_ID),
  );
  return createElement(EpicSessionContext.Provider, {
    value: handle,
    children: props.children,
  });
}

describe("a pending chat row across an in-place session swap", () => {
  beforeEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
    signedInAs(USER_ID);
    useInitialChatHandoffStore.getState().resetForTests();
    useEpicCanvasStore.setState({
      pendingCreateArtifactIds: new Set<string>(),
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    __getOpenEpicRegistryForTests().disposeAll();
    useInitialChatHandoffStore.getState().resetForTests();
    useAuthStore.getState().setSignedOut();
  });

  it("is carried into the successor with the createdAt it was begun at", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const outgoing = openLoadedEpicSessionAtHost(EPIC_ID, OLD_HOST);
    mountEpicSession(outgoing);
    const begunAt = Date.now();
    beginPendingChatCreation(EPIC_ID, pending(CHAT_BEFORE));
    vi.advanceTimersByTime(5_000);

    const successor = openLoadedEpicSessionAtHost(EPIC_ID, NEW_HOST);
    await replaceMountedEpicSessionCarryingChats(outgoing, successor);

    expect(mountedChatIds(successor)).toEqual([CHAT_BEFORE]);
    expect(chatCreatedAt(successor, CHAT_BEFORE)).toBe(begunAt);
  });

  it("carries only what the old store still holds: a creation its record retired or a removal retracted stays behind", async () => {
    const outgoing = openLoadedEpicSessionAtHost(EPIC_ID, OLD_HOST);
    mountEpicSession(outgoing);
    beginPendingChatCreation(EPIC_ID, pending(CHAT_BEFORE));
    beginPendingChatCreation(EPIC_ID, pending(CHAT_SERVED));
    beginPendingChatCreation(EPIC_ID, pending(CHAT_RETRACTED));
    outgoing.store
      .getState()
      .applyChatRecords(
        [{ ...chatListRow(CHAT_SERVED, "Served", 1), originHostId: OLD_HOST }],
        null,
      );
    outgoing.store.getState().applyChatRecordDeltas([
      {
        kind: "remove",
        epicId: EPIC_ID,
        ownerUserId: USER_ID,
        originHostId: OLD_HOST,
        chatId: CHAT_RETRACTED,
        reason: "deleted",
        ownerEpoch: 0,
      },
    ]);

    const successor = openLoadedEpicSessionAtHost(EPIC_ID, NEW_HOST);
    await replaceMountedEpicSessionCarryingChats(outgoing, successor);
    await successor.flush();
    // Before any answer: the creation it carries, and the served chat the old
    // session showed as a record, held provisionally. Neither retired nor
    // removed creation is back.
    expect(mountedChatIds(successor)).toEqual([CHAT_BEFORE, CHAT_SERVED]);
    // The rows the old session showed stand in until the first list answer;
    // this case is about the creations carried beside them.
    await answerFirstChatList(successor);

    expect(mountedChatIds(successor)).toEqual([CHAT_BEFORE]);
  });

  it("leaves behind a creation whose removal main sent before the swap, though neither the worker nor main's projection had taken it when the swap began", async () => {
    const outgoing = await openLoadedQueuedEpicSession(EPIC_ID);
    mountEpicSession(outgoing);
    beginPendingChatCreation(EPIC_ID, pending(CHAT_BEFORE));
    beginPendingChatCreation(EPIC_ID, pending(CHAT_RETRACTED));
    await outgoing.flush();
    outgoing.store.getState().applyChatRecordDeltas([
      {
        kind: "remove",
        epicId: EPIC_ID,
        ownerUserId: USER_ID,
        originHostId: OLD_HOST,
        chatId: CHAT_RETRACTED,
        reason: "deleted",
        ownerEpoch: 0,
      },
    ]);
    expect(mountedChatIds(outgoing)).toEqual([CHAT_BEFORE, CHAT_RETRACTED]);

    const successor = openLoadedEpicSessionAtHost(EPIC_ID, NEW_HOST);
    const swapped = replaceMountedEpicSessionCarryingChats(outgoing, successor);
    await outgoing.flush();
    await swapped;

    expect(mountedChatIds(successor)).toEqual([CHAT_BEFORE]);
  });

  it("carries nothing when a removal reaches the outgoing session after the swap read it", async () => {
    const outgoing = await openLoadedQueuedEpicSession(EPIC_ID);
    mountEpicSession(outgoing);
    beginPendingChatCreation(EPIC_ID, pending(CHAT_BEFORE));
    beginPendingChatCreation(EPIC_ID, pending(CHAT_RETRACTED));
    await outgoing.flush();

    const successor = openLoadedEpicSessionAtHost(EPIC_ID, NEW_HOST);
    const swapped = replaceMountedEpicSessionCarryingChats(outgoing, successor);
    outgoing.store.getState().applyChatRecordDeltas([
      {
        kind: "remove",
        epicId: EPIC_ID,
        ownerUserId: USER_ID,
        originHostId: OLD_HOST,
        chatId: CHAT_RETRACTED,
        reason: "deleted",
        ownerEpoch: 0,
      },
    ]);
    await outgoing.flush();
    await swapped;
    await successor.flush();
    expect(mountedChatIds(successor)).toEqual([]);
    await answerFirstChatList(successor);

    expect(mountedChatIds(successor)).toEqual([]);
  });

  it("does not carry a creation whose chat the successor already confirmed deleted on its host, though the deletion is filed under the chat's environment owner", async () => {
    const outgoing = openLoadedEpicSessionAtHost(EPIC_ID, OLD_HOST);
    mountEpicSession(outgoing);
    beginPendingChatCreation(EPIC_ID, pending(CHAT_BEFORE));
    beginPendingChatCreation(EPIC_ID, pending(CHAT_AFTER));
    const successor = openLoadedEpicSessionAtHost(EPIC_ID, NEW_HOST);
    successor.store.getState().applyConfirmedChatMutation({
      kind: "remove",
      ownerUserId: ENVIRONMENT_OWNER,
      originHostId: OLD_HOST,
      chatId: CHAT_BEFORE,
    });
    // The same chat id deleted on another host is a different chat.
    successor.store.getState().applyConfirmedChatMutation({
      kind: "remove",
      ownerUserId: ENVIRONMENT_OWNER,
      originHostId: NEW_HOST,
      chatId: CHAT_AFTER,
    });

    await replaceMountedEpicSessionCarryingChats(outgoing, successor);

    expect(mountedChatIds(successor)).toEqual([CHAT_AFTER]);
  });

  it("is cleared from the successor: a clear after the swap reaches the carried row, never the one left in the old store", async () => {
    const outgoing = openLoadedEpicSessionAtHost(EPIC_ID, OLD_HOST);
    mountEpicSession(outgoing);
    beginPendingChatCreation(EPIC_ID, pending(CHAT_BEFORE));
    const successor = openLoadedEpicSessionAtHost(EPIC_ID, NEW_HOST);
    await replaceMountedEpicSessionCarryingChats(outgoing, successor);
    beginPendingChatCreation(EPIC_ID, pending(CHAT_AFTER));
    expect(mountedChatIds(successor)).toEqual([CHAT_AFTER, CHAT_BEFORE]);

    clearPendingChatCreation(EPIC_ID, CHAT_BEFORE);
    expect(mountedChatIds(successor)).toEqual([CHAT_AFTER]);
    expect(mountedChatIds(outgoing)).toEqual([CHAT_BEFORE]);

    clearPendingChatCreation(EPIC_ID, CHAT_AFTER);
    expect(mountedChatIds(successor)).toEqual([]);
    expect(mountedChatIds(outgoing)).toEqual([CHAT_BEFORE]);
  });

  it("lands in the successor when begun after the swap", () => {
    const outgoing = openLoadedEpicSessionAtHost(EPIC_ID, OLD_HOST);
    mountEpicSession(outgoing);
    const successor = openLoadedEpicSessionAtHost(EPIC_ID, NEW_HOST);
    replaceMountedEpicSession(outgoing, successor);

    beginPendingChatCreation(EPIC_ID, pending(CHAT_AFTER));

    expect(mountedChatIds(successor)).toEqual([CHAT_AFTER]);
    expect(mountedChatIds(outgoing)).toEqual([]);
  });

  it("is read by the initial-chat handoff as the projected chat: the swap carries it, the mark stays released past the 60 s deadline, and the successor's real record retires it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const outgoing = openLoadedEpicSessionAtHost(EPIC_ID, OLD_HOST);
    mountEpicSession(outgoing);
    useInitialChatHandoffStore.getState().register({
      hostId: OLD_HOST,
      userId: USER_ID,
      epicId: EPIC_ID,
      chatId: CHAT_BEFORE,
      content: { type: "doc", content: [{ type: "paragraph" }] },
      settings: SETTINGS,
      worktreeIntent: null,
      placement: null,
      opensNewTask: false,
      messageId: "msg-swap",
      clientActionId: "cai-swap",
      createdAt: Date.now(),
    });
    const handoffStatus = (): string | null =>
      Object.values(useInitialChatHandoffStore.getState().handoffs).at(0)
        ?.status ?? null;
    const marked = (): boolean =>
      useEpicCanvasStore.getState().pendingCreateArtifactIds.has(CHAT_BEFORE);
    renderHook(() => useInitialChatHandoff(EPIC_ID, TAB_ID), {
      wrapper: FollowMountedSession,
    });
    // No chat is projected yet, so the handoff waits and holds the mark.
    expect(handoffStatus()).toBe("pending");
    expect(marked()).toBe(true);

    // The pending row is the projected chat the handoff was waiting for.
    act(() => {
      beginPendingChatCreation(EPIC_ID, pending(CHAT_BEFORE));
    });
    expect(handoffStatus()).not.toBe("pending");
    expect(marked()).toBe(false);
    const begunAt = chatCreatedAt(outgoing, CHAT_BEFORE);

    const successor = openLoadedEpicSessionAtHost(EPIC_ID, NEW_HOST);
    await act(async () => {
      vi.advanceTimersByTime(1_000);
      await replaceMountedEpicSessionCarryingChats(outgoing, successor);
    });
    expect(mountedChatIds(successor)).toEqual([CHAT_BEFORE]);
    expect(chatCreatedAt(successor, CHAT_BEFORE)).toBe(begunAt);
    expect(marked()).toBe(false);
    act(() => {
      vi.advanceTimersByTime(61_000);
    });
    expect(handoffStatus()).not.toBe("failed");
    expect(marked()).toBe(false);

    act(() => {
      successor.store.getState().applyChatRecords(
        [
          {
            ...chatListRow(CHAT_BEFORE, "Served", 1),
            originHostId: OLD_HOST,
          },
        ],
        null,
      );
    });
    expect(successor.store.getState().chats.byId[CHAT_BEFORE].title).toBe(
      "Served",
    );
    expect(successor.store.getState().holdsPendingChatCreations).toBe(false);
    expect(marked()).toBe(false);
  });

  describe("provisional rows of the replaced session", () => {
    const CHAT_ORIGINAL_HOST = chatListRow(CHAT_SERVED, "", 1).originHostId;

    async function showRows(
      outgoing: OpenedStoreForTest,
      chatIds: readonly string[],
    ): Promise<void> {
      mountEpicSession(outgoing);
      outgoing.store.getState().applyChatRecords(
        chatIds.map((chatId) => chatListRow(chatId, chatId, 1)),
        null,
      );
      await outgoing.flush();
    }

    /** What the controller's `startRepoint` gives a candidate. */
    async function carryAtCandidateCreation(
      outgoing: OpenedStoreForTest,
      successor: OpenedStoreForTest,
    ): Promise<void> {
      const shown = outgoing.store.getState();
      successor.store
        .getState()
        .carryProvisionalRecords(shown.chats, shown.recordStandIns);
      await successor.flush();
    }

    function recordChatIds(handle: OpenedStoreForTest): string[][] {
      const seen: string[][] = [];
      handle.store.subscribe((state) => {
        seen.push([...state.chats.allIds]);
      });
      return seen;
    }

    it("never shows a creation the successor cleared between the candidate carry and the swap", async () => {
      const outgoing = openLoadedEpicSessionAtHost(EPIC_ID, OLD_HOST);
      await showRows(outgoing, [CHAT_A, CHAT_B]);
      beginPendingChatCreation(EPIC_ID, pending(CHAT_BEFORE));
      await outgoing.flush();
      expect(mountedChatIds(outgoing)).toEqual(
        [CHAT_A, CHAT_B, CHAT_BEFORE].sort(),
      );
      const successor = openLoadedEpicSessionAtHost(EPIC_ID, NEW_HOST);
      await carryAtCandidateCreation(outgoing, successor);
      successor.store.getState().clearPendingChatCreation(CHAT_BEFORE);
      await successor.flush();
      const seen = recordChatIds(successor);

      replaceMountedEpicSession(outgoing, successor);
      await successor.flush();

      expect(mountedChatIds(successor)).toEqual([CHAT_A, CHAT_B]);
      expect(seen.flat()).not.toContain(CHAT_BEFORE);
    });

    it.each([
      {
        name: "a removal delta",
        remove: (successor: OpenedStoreForTest) => {
          successor.store.getState().applyChatRecordDeltas([
            {
              kind: "remove",
              epicId: EPIC_ID,
              ownerUserId: USER_ID,
              originHostId: CHAT_ORIGINAL_HOST,
              chatId: CHAT_A,
              reason: "deleted",
              ownerEpoch: 0,
            },
          ]);
        },
      },
      {
        name: "a confirmed deletion on the row's host",
        remove: (successor: OpenedStoreForTest) => {
          successor.store.getState().applyConfirmedChatMutation({
            kind: "remove",
            ownerUserId: USER_ID,
            originHostId: CHAT_ORIGINAL_HOST,
            chatId: CHAT_A,
          });
        },
      },
    ])(
      "does not bring back a chat the successor removed by $name between the candidate carry and the swap",
      async ({ remove }) => {
        const outgoing = openLoadedEpicSessionAtHost(EPIC_ID, OLD_HOST);
        await showRows(outgoing, [CHAT_A, CHAT_B]);
        const successor = openLoadedEpicSessionAtHost(EPIC_ID, NEW_HOST);
        await carryAtCandidateCreation(outgoing, successor);
        expect(mountedChatIds(successor)).toEqual([CHAT_A, CHAT_B]);
        remove(successor);
        await successor.flush();
        const seen = recordChatIds(successor);

        replaceMountedEpicSession(outgoing, successor);
        await successor.flush();

        expect(mountedChatIds(successor)).toEqual([CHAT_B]);
        expect(seen.flat()).not.toContain(CHAT_A);
      },
    );

    it("keeps a chat out of the second successor of a chained swap when its deletion on its original host was confirmed before that carry", async () => {
      const outgoing = openLoadedEpicSessionAtHost(EPIC_ID, OLD_HOST);
      await showRows(outgoing, [CHAT_A, CHAT_B]);
      const first = openLoadedEpicSessionAtHost(EPIC_ID, NEW_HOST);
      replaceMountedEpicSession(outgoing, first);
      await first.flush();
      expect(mountedChatIds(first)).toEqual([CHAT_A, CHAT_B]);
      expect(first.store.getState().chats.byId[CHAT_A].hostId).toBe(
        CHAT_ORIGINAL_HOST,
      );

      const second = openLoadedEpicSessionAtHost(EPIC_ID, OLD_HOST);
      second.store.getState().applyConfirmedChatMutation({
        kind: "remove",
        ownerUserId: USER_ID,
        originHostId: CHAT_ORIGINAL_HOST,
        chatId: CHAT_A,
      });
      await second.flush();
      replaceMountedEpicSession(first, second);
      await second.flush();

      expect(mountedChatIds(second)).toEqual([CHAT_B]);
    });

    it("drops a creation from the stand-ins when its record arrives identical to it, and carries that chat at the next swap", async () => {
      const outgoing = openLoadedEpicSessionAtHost(EPIC_ID, OLD_HOST);
      mountEpicSession(outgoing);
      beginPendingChatCreation(EPIC_ID, {
        ...pending(CHAT_A),
        harnessId: undefined,
      });
      beginPendingChatCreation(EPIC_ID, pending(CHAT_B));
      await outgoing.flush();
      expect(outgoing.store.getState().recordStandIns.pendingChatIds).toEqual([
        CHAT_A,
        CHAT_B,
      ]);
      const shownBefore = outgoing.store.getState().chats;
      const createdAt = chatCreatedAt(outgoing, CHAT_A);

      outgoing.store.getState().applyChatRecords(
        [
          {
            ...chatListRow(CHAT_A, "", 1),
            originHostId: OLD_HOST,
            createdAt,
            updatedAt: createdAt,
            // A stand-in names no harness, so an identical record names none.
            runSettingsSummary: null,
          },
        ],
        null,
      );
      await outgoing.flush();

      // The record projects exactly as its stand-in did, so the visible list
      // did not change at all.
      expect(outgoing.store.getState().chats).toBe(shownBefore);
      expect(outgoing.store.getState().recordStandIns.pendingChatIds).toEqual([
        CHAT_B,
      ]);

      const successor = openLoadedEpicSessionAtHost(EPIC_ID, NEW_HOST);
      await carryAtCandidateCreation(outgoing, successor);
      await replaceMountedEpicSessionCarryingChats(outgoing, successor);
      await successor.flush();

      const standIns = successor.store.getState().recordStandIns;
      expect(mountedChatIds(successor)).toEqual([CHAT_A, CHAT_B]);
      expect(standIns.provisionalChatSourceHosts).toEqual({
        [CHAT_A]: OLD_HOST,
      });
      expect(standIns.pendingChatIds).toEqual([CHAT_B]);
    });

    it("shows the harness its record names when the record replaces a creation's stand-in", async () => {
      const outgoing = openLoadedEpicSessionAtHost(EPIC_ID, OLD_HOST);
      mountEpicSession(outgoing);
      beginPendingChatCreation(EPIC_ID, pending(CHAT_A));
      await outgoing.flush();
      const shownBefore = outgoing.store.getState().chats;
      expect(shownBefore.byId[CHAT_A].runSettingsSummary).toBe("claude");
      expect(shownBefore.byId[CHAT_A].listedHarnessId).toBeUndefined();
      const createdAt = chatCreatedAt(outgoing, CHAT_A);

      outgoing.store.getState().applyChatRecords(
        [
          {
            ...chatListRow(CHAT_A, "", 1),
            originHostId: OLD_HOST,
            createdAt,
            updatedAt: createdAt,
            runSettingsSummary: "claude",
          },
        ],
        null,
      );
      await outgoing.flush();

      const shownAfter = outgoing.store.getState().chats;
      expect(shownAfter).not.toBe(shownBefore);
      expect(shownAfter.byId[CHAT_A]).toMatchObject({
        runSettingsSummary: "claude",
        listedHarnessId: "claude",
      });
      expect(outgoing.store.getState().recordStandIns.pendingChatIds).toEqual(
        [],
      );
    });

    it("keeps a provisional chat whose same-id chat on another host was deleted", async () => {
      const outgoing = openLoadedEpicSessionAtHost(EPIC_ID, OLD_HOST);
      await showRows(outgoing, [CHAT_A, CHAT_B]);
      const successor = openLoadedEpicSessionAtHost(EPIC_ID, NEW_HOST);
      await carryAtCandidateCreation(outgoing, successor);

      successor.store.getState().applyConfirmedChatMutation({
        kind: "remove",
        ownerUserId: USER_ID,
        originHostId: "host-elsewhere",
        chatId: CHAT_A,
      });
      await successor.flush();
      replaceMountedEpicSession(outgoing, successor);
      await successor.flush();

      expect(mountedChatIds(successor)).toEqual([CHAT_A, CHAT_B]);
    });
  });
});
