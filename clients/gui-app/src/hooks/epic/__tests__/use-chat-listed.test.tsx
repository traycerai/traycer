import type { ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useChatListed } from "@/hooks/epic/use-chats-ahead";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { createLegacyChatSessionHarness } from "@/stores/chats/__tests__/chat-session-test-support";
import type { OpeningTaskChats } from "@/stores/chats/opening-transcript";
import { chatsAheadOf } from "@/stores/epics/open-epic/chats-ahead";
import {
  chatRowAhead,
  listedChatRecord,
  silentLaneFactories,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTestAtHost,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC = "epic-listed";
const VIEWER = "viewer-a";
const CHAT = {
  epicId: EPIC,
  chatId: "bot",
  hostId: "host-1",
  ownerUserId: VIEWER,
};
type AskedChat = Parameters<typeof useChatListed>[1];

let opened: OpenedStoreForTest;

function signIn(userId: string): void {
  act(() => {
    useAuthStore.setState({
      profile: { userId, userName: userId, email: `${userId}@example.com` },
    });
  });
}

function row(chatId: string, pendingMove: boolean) {
  return chatRowAhead(
    listedChatRecord({
      chatId,
      title: "Bot",
      parentChatId: null,
      ownerUserId: VIEWER,
      originHostId: CHAT.hostId,
      docResident: false,
    }),
    { pendingMove },
  );
}

const ROWS = [row(CHAT.chatId, false), row("converting", true)];

/** Opens the chat's own stream, which has brought `ROWS`; the answer closes it. */
function openStream(
  word: OpeningTaskChats["word"],
  servingHostId: string,
): () => void {
  const registry = __getChatSessionRegistryForTests();
  const { handle } = createLegacyChatSessionHarness({
    ...CHAT,
    snapshotHostId: CHAT.hostId,
    userId: VIEWER,
  });
  handle.store.setState({ openingTaskChats: { rows: ROWS, word } });
  registry.acquire({ ...CHAT, scopeKey: "tile" }, () => ({
    ...handle,
    servingHostId,
  }));
  return () => {
    registry.forceReleaseWhere(EPIC, () => true);
  };
}

/** Shows the viewer's chat ahead of the task's list; the answer ends that by a word. */
function nameChat(rows: typeof ROWS): (last: "ended" | "lost") => void {
  const ahead = chatsAheadOf(rows, true, VIEWER);
  if (ahead === null) throw new Error("the row is the viewer's own");
  const ends = new Set<() => void>();
  let word: "open" | "ended" | "lost" = "open";
  act(() => {
    opened.store.getState().showChatsAhead(ahead, {
      word: () => word,
      subscribe: (listener) => {
        ends.add(listener);
        return () => ends.delete(listener);
      },
    });
  });
  return (last) => {
    word = last;
    act(() => {
      ends.forEach((end) => end());
    });
  };
}

function ask(asked: AskedChat) {
  return renderHook((chat: AskedChat) => useChatListed(false, chat), {
    initialProps: asked,
    wrapper: (props: { readonly children: ReactNode }) => (
      <EpicSessionContext value={opened}>{props.children}</EpicSessionContext>
    ),
  });
}

beforeEach(() => {
  signIn(VIEWER);
  opened = openStoreForTestAtHost(
    {
      epicId: EPIC,
      userId: VIEWER,
      factories: silentLaneFactories(),
      writeCommand: null,
    },
    CHAT.hostId,
  );
});

afterEach(() => {
  cleanup();
  opened.dispose();
  useAuthStore.setState({ profile: null });
});

describe("whether a chat is there to be opened before the task lists it", () => {
  it("lets a pressed bot elsewhere open its own stream before the task lists it", () => {
    const { result } = ask({ ...CHAT, hostId: "away" });
    expect(result.current).toBe(false);
    nameChat([
      { ...row(CHAT.chatId, false), origin: "foreign", originHostId: "away" },
    ]);
    expect(result.current).toBe(true);
  });

  it("does not take a task list from a stream served elsewhere", () => {
    const close = openStream("open", "away");
    expect(ask(CHAT).result.current).toBe(false);
    act(close);
  });

  it("no, before anything named it", () => {
    expect(ask(CHAT).result.current).toBe(false);
  });

  it.each([
    ["their stream is lost", "lost", []],
    ["their computer took them back", "ended", null],
  ] as const)(
    "yes once chats ahead of the list named it, also when %s",
    (_, last, left) => {
      const { result } = ask(CHAT);
      const end = nameChat(ROWS);
      expect(result.current).toBe(true);

      end(last);
      expect(opened.store.getState().chatsAhead).toEqual(left);
      expect(result.current).toBe(true);
    },
  );

  it.each([
    ["open", true],
    ["frozen", true],
    ["ended", false],
  ] as const)(
    "of a chat that its own stream named, which is %s: %s",
    (word, there) => {
      const close = openStream(word, CHAT.hostId);
      expect(ask(CHAT).result.current).toBe(there);
      act(close);
    },
  );

  it("no for one that its computer still converts", () => {
    const { result } = ask({ ...CHAT, chatId: "converting" });
    nameChat(ROWS);
    expect(result.current).toBe(false);
  });

  it.each([
    ["another chat", { chatId: "other" }],
    ["another computer's", { hostId: "host-2" }],
    ["another person's", { ownerUserId: "viewer-b" }],
  ])("no for %s, though the first one was named", (_, change) => {
    const { result, rerender } = ask(CHAT);
    nameChat(ROWS);
    rerender({ ...CHAT, ...change });
    expect(result.current).toBe(false);
  });

  it.each([
    ["chat", { chatId: "other" }],
    ["computer", { hostId: "host-2" }],
    ["owner", { ownerUserId: "viewer-b" }],
    ["owner, by saying none", { ownerUserId: undefined }],
  ])(
    "forgets it when the tile has asked about another %s meanwhile",
    (_, change) => {
      const { result, rerender } = ask(CHAT);
      nameChat(ROWS)("ended");
      rerender({ ...CHAT, ...change });
      expect(result.current).toBe(false);

      rerender(CHAT);
      expect(result.current).toBe(false);
    },
  );

  it("keeps it when the tile learns whose chat it is, until it no longer says so", () => {
    const { result, rerender } = ask({ ...CHAT, ownerUserId: undefined });
    nameChat(ROWS)("ended");
    expect(result.current).toBe(true);
    rerender(CHAT);
    expect(result.current).toBe(true);

    rerender({ ...CHAT, ownerUserId: undefined });
    expect(result.current).toBe(false);
  });

  it("forgets it when somebody else has signed in meanwhile", () => {
    const { result } = ask(CHAT);
    nameChat(ROWS)("ended");
    signIn("viewer-b");
    expect(result.current).toBe(false);

    signIn(VIEWER);
    expect(result.current).toBe(false);
  });
});
