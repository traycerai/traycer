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
import { useEpicChatRecords } from "@/lib/epic-selectors";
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

function pending(chatId: string): PendingChatCreation {
  return {
    chatId,
    hostId: COMPUTER,
    parentChatId: null,
    title: "",
    ownerUserId: VIEWER,
    // The harness the create stated, which `chatListRow`'s record states too.
    harnessId: "claude",
  };
}

/** A session whose host has answered its list with these chats, mounted. */
async function mountedWithChats(
  hostId: string,
  chats: readonly string[],
): Promise<OpenedStoreForTest> {
  const session = openLoadedEpicSessionAtHost(EPIC_ID, hostId);
  session.store.getState().applyChatRecords(
    chats.map((id) => chatListRow(id, `Chat ${id}`, 1)),
    null,
  );
  mountEpicSession(session);
  await waitFor(() => {
    expect(chatIds(session)).toEqual([...chats].sort());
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

/** The chats in every committed frame of what the sidebar reads, oldest first. */
function watchSidebar(): readonly (readonly string[])[] {
  const frames: (readonly string[])[] = [];
  renderHook(
    () => {
      const chats = useEpicChatRecords();
      const ids = chats.map((chat) => chat.id).sort();
      useEffect(() => {
        frames.push(ids);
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

  it.each([
    {
      case: "the viewer's bot on the requested host",
      botHost: COMPUTER,
      botOwner: VIEWER,
      inherited: "future-harness",
    },
    {
      case: "an environment-owned bot the requested host lists as the viewer's",
      botHost: COMPUTER,
      botOwner: "env_team",
      inherited: "future-harness",
    },
    {
      case: "a same-id bot on a different host",
      botHost: POOL,
      botOwner: VIEWER,
      inherited: undefined,
    },
  ])(
    "shows the pending harness for $case and keeps explicit settings",
    async ({ botHost, botOwner, inherited }) => {
      const session = openLoadedEpicSessionAtHost(EPIC_ID, COMPUTER);
      session.store.getState().applyChatRecords(
        [
          {
            ...chatListRow("bot", "Bot", 1),
            chatKind: "bot",
            ownerUserId: botOwner,
            originHostId: botHost,
            runSettingsSummary: "future-harness",
          },
        ],
        null,
      );
      mountEpicSession(session);
      await waitFor(() => expect(chatIds(session)).toEqual(["bot"]));

      beginPendingChatCreation(EPIC_ID, {
        ...pending("thread-inherited"),
        parentChatId: "bot",
        thread: { botChatId: "bot", anchorMessageId: null, anchorAt: null },
        harnessId: undefined,
      });
      beginPendingChatCreation(EPIC_ID, {
        ...pending("thread-own"),
        parentChatId: "bot",
        thread: { botChatId: "bot", anchorMessageId: null, anchorAt: null },
        harnessId: "codex",
      });

      await waitFor(() => {
        const chats = session.store.getState().chats.byId;
        expect(chats["thread-inherited"]).toMatchObject({
          runSettingsSummary: inherited,
        });
        expect(chats["thread-own"].runSettingsSummary).toBe("codex");
      });
    },
  );

  it("keeps the pending harness unset when the same-id bot belongs to the account now signed in", async () => {
    const otherUserId = "user-b";
    signedInAs(otherUserId);
    const session = openLoadedEpicSessionAtHost(EPIC_ID, COMPUTER);
    session.store.getState().applyChatRecords(
      [
        {
          ...chatListRow("bot", "Bot", 1),
          chatKind: "bot",
          ownerUserId: otherUserId,
          originHostId: COMPUTER,
          runSettingsSummary: "cursor",
        },
      ],
      null,
    );
    mountEpicSession(session);
    await waitFor(() => expect(chatIds(session)).toEqual(["bot"]));

    beginPendingChatCreation(EPIC_ID, {
      ...pending("thread-inherited"),
      parentChatId: "bot",
      thread: { botChatId: "bot", anchorMessageId: null, anchorAt: null },
      harnessId: undefined,
    });
    await session.flush();
    signedInAs(VIEWER);

    await waitFor(() => {
      expect(
        session.store.getState().chats.byId["thread-inherited"],
      ).toMatchObject({
        userId: VIEWER,
        runSettingsSummary: undefined,
      });
    });
  });

  it("keeps every chat in every frame through the swap and through a first list that names only one of them", async () => {
    const outgoing = await mountedWithChats(COMPUTER, ["chat-1", "chat-2"]);
    const frames = watchSidebar();
    expect(frames.at(-1)).toEqual(["chat-1", "chat-2"]);
    const before = frames.length;
    const successor = openLoadedEpicSessionAtHost(EPIC_ID, POOL);

    act(() => {
      replaceMountedEpicSession(outgoing, successor);
    });
    await waitFor(() => {
      expect(chatIds(successor)).toEqual(["chat-1", "chat-2"]);
    });

    act(() => {
      successor.store
        .getState()
        .applyChatRecords([chatListRow("chat-1", "Served", 2)], null);
    });
    await waitFor(() => {
      expect(successor.store.getState().chats.byId["chat-1"].title).toBe(
        "Served",
      );
    });

    const swapFrames = frames.slice(before);
    expect(swapFrames.length).toBeGreaterThan(0);
    expect(
      swapFrames.filter((frame) => frame.join() !== "chat-1,chat-2"),
    ).toEqual([]);
  });

  it("keeps the chats over an empty list from another computer, and lets their own computer's list decide once it serves the task again", async () => {
    const outgoing = await mountedWithChats(COMPUTER, ["chat-1", "chat-2"]);
    const successor = openLoadedEpicSessionAtHost(EPIC_ID, POOL);
    act(() => {
      replaceMountedEpicSession(outgoing, successor);
      successor.store.getState().applyChatRecords([], null);
      successor.store.getState().markChatRecordListAuthoritative();
    });
    await waitFor(() => {
      expect(successor.store.getState().chatRecordListAuthoritative).toBe(true);
    });
    expect(chatIds(successor)).toEqual(["chat-1", "chat-2"]);

    const returned = openLoadedEpicSessionAtHost(EPIC_ID, LISTED_HOST);
    act(() => {
      replaceMountedEpicSession(successor, returned);
    });
    await waitFor(() => {
      expect(chatIds(returned)).toEqual(["chat-1", "chat-2"]);
    });
    act(() => {
      returned.store
        .getState()
        .applyChatRecords([chatListRow("chat-1", "Chat chat-1", 1)], null);
    });
    await waitFor(() => {
      expect(chatIds(returned)).toEqual(["chat-1"]);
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
      const outgoing = await mountedWithChats(COMPUTER, carried);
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

      // The successor's first answer omits the chat it never created.
      act(() => {
        successor.store.getState().applyChatRecords([], null);
        successor.store.getState().markChatRecordListAuthoritative();
      });
      await waitFor(() => {
        expect(successor.store.getState().chatRecordListAuthoritative).toBe(
          true,
        );
      });
      expect(chatIds(successor)).toEqual([...carried, "chat-new"].sort());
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
        expect(chatIds(successor)).toEqual(carried);
      });
    },
  );

  it("publishes which rows are stand-ins when a pending creation retires into an identical record row, leaving the visible rows as they were, and carries that row on", async () => {
    // A contract guard on what a retired creation leaves published. The replica
    // also publishes the stand-in list whenever a record row is ingested or the
    // last pending creation goes, so this does not pin the table's own
    // metadata-only publication; the case below does.
    vi.spyOn(Date, "now").mockReturnValue(PENDING_AT);
    const outgoing = await mountedWithChats(COMPUTER, []);
    beginPendingChatCreation(EPIC_ID, {
      ...pending("chat-new"),
      harnessId: undefined,
    });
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
          // A stand-in names no harness, so an identical record names none.
          runSettingsSummary: null,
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

  it("updates both the stand-in list and the carried row's host when a second carry brings the same row from another host", async () => {
    const first = await mountedWithChats(COMPUTER, ["chat-1"]);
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
      .carryProvisionalRecords(shown.chats, shown.recordStandIns);
    await waitFor(() => {
      expect(
        third.store.getState().recordStandIns.provisionalChatSourceHosts,
      ).toEqual({ "chat-1": LISTED_HOST });
    });
    expect(third.store.getState().chats.byId["chat-1"].hostId).toBe(
      LISTED_HOST,
    );

    // The second session's answer serves the same chat from its own host, and
    // the swap then carries it again: both the stand-in source and the carried
    // row move to the new host.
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
    expect(third.store.getState().chats.byId["chat-1"].hostId).toBe(POOL);
  });
});
