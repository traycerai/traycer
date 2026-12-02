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
/** The host the list fixtures say every chat row was served by. */
const LISTED_HOST = "test-host";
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
  readonly agents: readonly string[];
}

/** Every committed frame of what the sidebar reads, oldest first. */
function watchSidebar(agentIds: readonly [string, string]): readonly Frame[] {
  const frames: Frame[] = [];
  renderHook(
    () => {
      const chats = useEpicChatRecords();
      const first = useEpicTerminalAgent(agentIds[0]);
      const second = useEpicTerminalAgent(agentIds[1]);
      const ids = chats.map((chat) => chat.id).sort();
      const shown = [
        ...(first === null ? [] : [first.id]),
        ...(second === null ? [] : [second.id]),
      ].sort();
      useEffect(() => {
        frames.push({ chats: ids, agents: shown });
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
    const frames = watchSidebar(["agent-1", "agent-2"]);
    expect(frames.at(-1)).toEqual({
      chats: ["chat-1", "chat-2"],
      agents: ["agent-1", "agent-2"],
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
          frame.chats.join() !== "chat-1,chat-2" ||
          frame.agents.join() !== "agent-1,agent-2",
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
    // Both planes hold the carried rows before either is answered.
    await waitFor(() => {
      expect(chatIds(successor)).toEqual(["chat-1"]);
      expect(agentIds(successor)).toEqual(["agent-1"]);
    });

    // Each plane is decided by its own answer.
    act(() => {
      successor.store.getState().applyChatRecords([], null);
    });
    await waitFor(() => {
      expect(chatIds(successor)).toEqual([]);
    });
    expect(agentIds(successor)).toEqual(["agent-1"]);

    act(() => {
      successor.store.getState().applyTuiAgentRecords([], null);
    });
    await waitFor(() => {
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

  it("publishes which rows are stand-ins when a pending creation retires into an identical record row, leaving the visible rows as they were, and carries that row on", async () => {
    // A contract guard on what a retired creation leaves published. The replica
    // also publishes the stand-in list whenever a record row is ingested or the
    // last pending creation goes, so this does not pin the table's own
    // metadata-only publication; the case below does.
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
    const shown = outgoing.store.getState();

    // The host's record for the chat this client asked for, as the host would
    // list it: the request's own host and title, stamped at the creation's time.
    outgoing.store.getState().applyChatRecords(
      [
        {
          ...chatListRow("chat-new", pending("chat-new").title, 1),
          originHostId: pending("chat-new").hostId,
          createdAt: PENDING_AT,
          updatedAt: PENDING_AT,
        },
      ],
      null,
    );

    await waitFor(() => {
      expect(outgoing.store.getState().recordStandIns.pendingChatIds).toEqual(
        [],
      );
    });
    const retired = outgoing.store.getState();
    // Nothing visible moved: the rows are the very slices the stand-in showed.
    expect(retired.chats).toBe(shown.chats);
    expect(retired.chatRecords).toBe(shown.chatRecords);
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

  it("publishes a changed stand-in list on its own, when a second carry brings the same rows from another host", async () => {
    const first = await mountedWithRows(COMPUTER, {
      chats: ["chat-1"],
      agents: [],
    });
    const second = openLoadedEpicSessionAtHost(EPIC_ID, POOL);
    act(() => {
      replaceMountedEpicSession(first, second);
    });
    await waitFor(() => {
      expect(chatIds(second)).toEqual(["chat-1"]);
    });

    // A third session, handed what the second shows before the second's own
    // list answers, as a swap does when it starts.
    const third = openLoadedEpicSessionAtHost(EPIC_ID, "host-third");
    const shown = second.store.getState();
    third.store
      .getState()
      .carryProvisionalRecords(
        shown.chats,
        shown.tuiAgents,
        shown.recordStandIns,
      );
    await waitFor(() => {
      expect(
        third.store.getState().recordStandIns.provisionalChatSourceHosts,
      ).toEqual({ "chat-1": LISTED_HOST });
    });
    const carriedOnce = third.store.getState();

    // The second session's answer serves the same chat from its own host, and
    // the swap then carries it again: the same row to see, another host behind it.
    act(() => {
      second.store
        .getState()
        .applyChatRecords(
          [{ ...chatListRow("chat-1", "Chat chat-1", 1), originHostId: POOL }],
          null,
        );
    });
    await waitFor(() => {
      expect(second.store.getState().chats.byId["chat-1"].hostId).toBe(POOL);
    });
    act(() => {
      replaceMountedEpicSession(second, third);
    });

    await waitFor(() => {
      expect(
        third.store.getState().recordStandIns.provisionalChatSourceHosts,
      ).toEqual({ "chat-1": POOL });
    });
    // Only the stand-in list moved: the rows shown are the same slices.
    expect(third.store.getState().chats).toBe(carriedOnce.chats);
    expect(third.store.getState().chatRecords).toBe(carriedOnce.chatRecords);
  });
});
