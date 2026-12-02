/**
 * A chat created on a task shows as a "creating…" row held by the mounted
 * session's store. The registry swaps that session for a successor in place
 * when a task is re-pointed, and the successor is a different store. The
 * registry, both stores and their runtime workers are real; the tile
 * navigation and the host id are the only stubs.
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
  replaceMountedEpicSession,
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
const CHAT_RETRACTED = "chat-retracted-before-swap";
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

  it("is carried into the successor with the createdAt it was begun at", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const outgoing = openLoadedEpicSessionAtHost(EPIC_ID, OLD_HOST);
    mountEpicSession(outgoing);
    const begunAt = Date.now();
    beginPendingChatCreation(EPIC_ID, pending(CHAT_BEFORE));
    vi.advanceTimersByTime(5_000);

    const successor = openLoadedEpicSessionAtHost(EPIC_ID, NEW_HOST);
    replaceMountedEpicSession(outgoing, successor);

    expect(mountedChatIds(successor)).toEqual([CHAT_BEFORE]);
    expect(chatCreatedAt(successor, CHAT_BEFORE)).toBe(begunAt);
  });

  it("carries only what the old store still holds: a creation its record retired or a removal retracted stays behind", () => {
    const outgoing = openLoadedEpicSessionAtHost(EPIC_ID, OLD_HOST);
    mountEpicSession(outgoing);
    beginPendingChatCreation(EPIC_ID, pending(CHAT_BEFORE));
    beginPendingChatCreation(EPIC_ID, pending(CHAT_SERVED));
    beginPendingChatCreation(EPIC_ID, pending(CHAT_RETRACTED));
    outgoing.store
      .getState()
      .applyChatRecords([chatListRow(CHAT_SERVED, "Served", 1)], null);
    outgoing.store.getState().applyChatRecordDelta({
      kind: "remove",
      epicId: EPIC_ID,
      chatId: CHAT_RETRACTED,
      reason: "deleted",
    });

    const successor = openLoadedEpicSessionAtHost(EPIC_ID, NEW_HOST);
    replaceMountedEpicSession(outgoing, successor);

    expect(mountedChatIds(successor)).toEqual([CHAT_BEFORE]);
  });

  it("is cleared from the successor: a clear after the swap reaches the carried row, never the one left in the old store", () => {
    const outgoing = openLoadedEpicSessionAtHost(EPIC_ID, OLD_HOST);
    mountEpicSession(outgoing);
    beginPendingChatCreation(EPIC_ID, pending(CHAT_BEFORE));
    const successor = openLoadedEpicSessionAtHost(EPIC_ID, NEW_HOST);
    replaceMountedEpicSession(outgoing, successor);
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

  it("is read by the initial-chat handoff as the projected chat: the swap carries it, the mark stays released past the 60 s deadline, and the successor's real record retires it", () => {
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
    act(() => {
      vi.advanceTimersByTime(1_000);
      replaceMountedEpicSession(outgoing, successor);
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
      successor.store
        .getState()
        .applyChatRecords([chatListRow(CHAT_BEFORE, "Served", 1)], null);
    });
    expect(successor.store.getState().chats.byId[CHAT_BEFORE].title).toBe(
      "Served",
    );
    expect(successor.store.getState().pendingChatCreations).toEqual([]);
    expect(marked()).toBe(false);
  });
});
