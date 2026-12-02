/**
 * What the sidebar's agents list shows while an open task's session is swapped
 * in place for a successor served by another computer, or by the pool. The
 * registry, both sessions' stores and their runtime workers are real, the list
 * is read through the hooks the sidebar uses, and only the host edge is absent:
 * the successor's own list answers are delivered by the test.
 */
import { createElement, useEffect, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  beginPendingChatCreation,
  clearPendingChatCreation,
  type PendingChatCreation,
} from "@/lib/chats/pending-chat-creations";
import { useEpicChatRecords, useEpicTerminalAgent } from "@/lib/epic-selectors";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import {
  chatListRow,
  mountEpicSession,
  openLoadedEpicSessionAtHost,
  replaceMountedEpicSession,
  replaceMountedEpicSessionCarryingChats,
  tuiAgentListRow,
} from "@/lib/registries/test-support/epic-session-swap-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-agents-list-swap";
const VIEWER = "user-a";
const COMPUTER = "host-computer";
const POOL = "host-pool";
const PENDING_AT = 1_700_000_000_000;

function signedInAs(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

function chatIds(handle: OpenedStoreForTest): string[] {
  return [...handle.store.getState().chats.allIds].sort();
}

function agentIds(handle: OpenedStoreForTest): string[] {
  return [...handle.store.getState().tuiAgents.allIds].sort();
}

function pending(chatId: string): PendingChatCreation {
  return {
    chatId,
    hostId: COMPUTER,
    parentChatId: null,
    title: "",
    ownerUserId: VIEWER,
  };
}

/** A session whose host has answered both lists with these rows, mounted. */
async function mountedWithRows(
  hostId: string,
  rows: {
    readonly chats: readonly string[];
    readonly agents: readonly string[];
  },
): Promise<OpenedStoreForTest> {
  const session = openLoadedEpicSessionAtHost(EPIC_ID, hostId);
  const { applyChatRecords, applyTuiAgentRecords } = session.store.getState();
  applyChatRecords(
    rows.chats.map((id) => chatListRow(id, `Chat ${id}`, 1)),
    null,
  );
  applyTuiAgentRecords(
    rows.agents.map((id) => tuiAgentListRow(id, `Agent ${id}`)),
    null,
  );
  mountEpicSession(session);
  await waitFor(() => {
    expect(chatIds(session)).toEqual([...rows.chats].sort());
    expect(agentIds(session)).toEqual([...rows.agents].sort());
  });
  return session;
}

/** Hands the sidebar's hooks whichever session the registry has mounted. */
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

interface Frame {
  readonly chats: readonly string[];
  readonly firstAgentShown: boolean;
}

/** Every committed frame of what the sidebar reads, oldest first. */
function watchSidebar(agentId: string): readonly Frame[] {
  const frames: Frame[] = [];
  renderHook(
    () => {
      const chats = useEpicChatRecords();
      const agent = useEpicTerminalAgent(agentId);
      const ids = chats.map((chat) => chat.id).sort();
      const shown = agent !== null;
      useEffect(() => {
        frames.push({ chats: ids, firstAgentShown: shown });
      });
    },
    { wrapper: FollowMountedSession },
  );
  return frames;
}

describe("the agents list across an in-place session swap", () => {
  beforeEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
    signedInAs(VIEWER);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    __getOpenEpicRegistryForTests().disposeAll();
    useAuthStore.getState().setSignedOut();
  });

  it("keeps every chat and terminal agent in every frame through the swap, until the successor's own lists answer", async () => {
    const outgoing = await mountedWithRows(COMPUTER, {
      chats: ["chat-1", "chat-2"],
      agents: ["agent-1", "agent-2"],
    });
    const frames = watchSidebar("agent-1");
    expect(frames.at(-1)).toEqual({
      chats: ["chat-1", "chat-2"],
      firstAgentShown: true,
    });
    const before = frames.length;
    const successor = openLoadedEpicSessionAtHost(EPIC_ID, POOL);

    act(() => {
      replaceMountedEpicSession(outgoing, successor);
    });
    await waitFor(() => {
      expect(chatIds(successor)).toEqual(["chat-1", "chat-2"]);
      expect(agentIds(successor)).toEqual(["agent-1", "agent-2"]);
    });

    const swapFrames = frames.slice(before);
    expect(swapFrames.length).toBeGreaterThan(0);
    expect(
      swapFrames.filter(
        (frame) =>
          frame.chats.join() !== "chat-1,chat-2" || !frame.firstAgentShown,
      ),
    ).toEqual([]);

    // The successor's own answers decide the list: chat-2 and agent-2 are not
    // served there, chat-1 and agent-1 are.
    act(() => {
      successor.store
        .getState()
        .applyChatRecords([chatListRow("chat-1", "Chat chat-1", 1)], null);
      successor.store
        .getState()
        .applyTuiAgentRecords(
          [tuiAgentListRow("agent-1", "Agent agent-1")],
          null,
        );
    });
    await waitFor(() => {
      expect(chatIds(successor)).toEqual(["chat-1"]);
      expect(agentIds(successor)).toEqual(["agent-1"]);
    });
  });

  it("empties the list when the successor's first answer is an empty one", async () => {
    const outgoing = await mountedWithRows(COMPUTER, {
      chats: ["chat-1"],
      agents: ["agent-1"],
    });
    const successor = openLoadedEpicSessionAtHost(EPIC_ID, POOL);
    act(() => {
      replaceMountedEpicSession(outgoing, successor);
    });
    await waitFor(() => {
      expect(chatIds(successor)).toEqual(["chat-1"]);
    });

    act(() => {
      successor.store.getState().applyChatRecords([], null);
      successor.store.getState().applyTuiAgentRecords([], null);
    });

    await waitFor(() => {
      expect(chatIds(successor)).toEqual([]);
      expect(agentIds(successor)).toEqual([]);
    });
  });

  it.each([
    {
      title: "alone",
      carried: [] as readonly string[],
    },
    {
      title: "beside a chat the computer served",
      carried: ["chat-1"] as readonly string[],
    },
  ])(
    "keeps a chat whose creation is still pending exactly once, and still pending, across the swap, $title",
    async ({ carried }) => {
      const outgoing = await mountedWithRows(COMPUTER, {
        chats: carried,
        agents: [],
      });
      beginPendingChatCreation(EPIC_ID, pending("chat-new"));
      await waitFor(() => {
        expect(chatIds(outgoing)).toEqual([...carried, "chat-new"].sort());
      });
      const successor = openLoadedEpicSessionAtHost(EPIC_ID, POOL);

      await replaceMountedEpicSessionCarryingChats(outgoing, successor);
      await waitFor(() => {
        expect(chatIds(successor)).toEqual([...carried, "chat-new"].sort());
      });
      expect(
        successor.store
          .getState()
          .chats.allIds.filter((id) => id === "chat-new"),
      ).toEqual(["chat-new"]);

      // The successor's first answer omits the chat it never created: a row
      // held only for display goes with it, a creation still awaiting its
      // record does not.
      act(() => {
        successor.store.getState().applyChatRecords([], null);
      });
      await waitFor(() => {
        expect(chatIds(successor)).toEqual(["chat-new"]);
      });
      expect(
        successor.store
          .getState()
          .chats.allIds.filter((id) => id === "chat-new"),
      ).toEqual(["chat-new"]);

      // A create that fails takes the row down, as it does in an unswapped
      // session.
      act(() => {
        clearPendingChatCreation(EPIC_ID, "chat-new");
      });
      await waitFor(() => {
        expect(chatIds(successor)).toEqual([]);
      });
    },
  );

  it("publishes which rows are stand-ins when a pending creation retires into an identical record row, and carries that row on", async () => {
    vi.spyOn(Date, "now").mockReturnValue(PENDING_AT);
    const outgoing = await mountedWithRows(COMPUTER, {
      chats: [],
      agents: [],
    });
    beginPendingChatCreation(EPIC_ID, pending("chat-new"));
    await waitFor(() => {
      expect(outgoing.store.getState().recordStandIns.pendingChatIds).toEqual([
        "chat-new",
      ]);
    });
    const standIn = outgoing.store.getState().chats.byId["chat-new"];

    // The host's record for it is the row the stand-in already shows.
    outgoing.store.getState().applyChatRecords(
      [
        {
          ...chatListRow("chat-new", standIn.title, 1),
          originHostId: standIn.hostId ?? COMPUTER,
          createdAt: standIn.createdAt,
          updatedAt: standIn.updatedAt,
        },
      ],
      null,
    );

    await waitFor(() => {
      expect(outgoing.store.getState().recordStandIns.pendingChatIds).toEqual(
        [],
      );
    });
    expect(chatIds(outgoing)).toEqual(["chat-new"]);

    // The swap that follows treats it as the record it now is.
    const successor = openLoadedEpicSessionAtHost(EPIC_ID, POOL);
    act(() => {
      replaceMountedEpicSession(outgoing, successor);
    });
    await waitFor(() => {
      expect(chatIds(successor)).toEqual(["chat-new"]);
    });
  });
});
