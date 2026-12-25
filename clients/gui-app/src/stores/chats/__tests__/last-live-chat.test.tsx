import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TokenUsage } from "@traycer/protocol/persistence/epic/foundation";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  evictChatTabPersistenceForChat,
  evictChatTabPersistenceForEpics,
} from "@/stores/chats/chat-tab-persistence-eviction";
import {
  readLastLiveChat,
  useRememberLiveFolders,
  useRememberLiveUsage,
  type LiveChatFolder,
  type LiveChatKey,
} from "@/stores/chats/last-live-chat";
import { liveChatFolder } from "./live-chat-folder-fixtures";

const CHAT: LiveChatKey = {
  epicId: "epic-1",
  chatId: "chat-1",
  hostId: "host-1",
};
const FOLDERS: ReadonlyArray<LiveChatFolder> = [liveChatFolder("/repo/app")];
const USAGE: TokenUsage = {
  inputTokens: 50_000,
  outputTokens: 1_000,
  totalTokens: 51_000,
  contextTokens: 50_000,
  contextWindow: 200_000,
};

function signIn(userId: string): void {
  act(() => {
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId, userName: userId, email: `${userId}@example.com` },
      contextMetadata: { userId, username: userId },
    });
  });
}

interface LiveValues {
  readonly chat: LiveChatKey;
  readonly folders: ReadonlyArray<LiveChatFolder> | null;
  readonly usage: TokenUsage | null;
}

/** A live chat's row, mounted and reporting what it has. */
function mountLiveChat(initialProps: LiveValues) {
  return renderHook(
    (values: LiveValues) => {
      useRememberLiveFolders(values.chat, values.folders);
      useRememberLiveUsage(values.chat, values.usage);
    },
    { initialProps },
  );
}

beforeEach(() => {
  // Signing out drops what an earlier case kept.
  act(() => {
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
  });
  signIn("user-a");
});

afterEach(cleanup);

describe("what a live chat's row had last", () => {
  it("reads back the folders and context use, and a later update replaces them", () => {
    const live = mountLiveChat({ chat: CHAT, folders: FOLDERS, usage: USAGE });

    expect(readLastLiveChat("user-a", CHAT)).toEqual({
      folders: FOLDERS,
      usage: USAGE,
    });

    const folders = [liveChatFolder("/repo/other")];
    const usage: TokenUsage = { ...USAGE, contextTokens: 80_000 };
    live.rerender({ chat: CHAT, folders, usage });

    expect(readLastLiveChat("user-a", CHAT)).toEqual({ folders, usage });
  });

  it("is read only for the chat, task and host it was kept for", () => {
    mountLiveChat({ chat: CHAT, folders: FOLDERS, usage: USAGE });

    expect(
      readLastLiveChat("user-a", { ...CHAT, chatId: "chat-2" }),
    ).toBeNull();
    expect(
      readLastLiveChat("user-a", { ...CHAT, epicId: "epic-2" }),
    ).toBeNull();
    expect(
      readLastLiveChat("user-a", { ...CHAT, hostId: "host-2" }),
    ).toBeNull();

    mountLiveChat({
      chat: { ...CHAT, hostId: "host-2" },
      folders: FOLDERS,
      usage: null,
    });

    expect(readLastLiveChat("user-a", CHAT)).toBeNull();
    // The first host's context use does not follow the chat to the second.
    expect(readLastLiveChat("user-a", { ...CHAT, hostId: "host-2" })).toEqual({
      folders: FOLDERS,
      usage: null,
    });
  });

  it("is dropped by a sign-out", () => {
    mountLiveChat({ chat: CHAT, folders: FOLDERS, usage: USAGE });

    act(() => {
      useAuthStore.setState({ status: "signed-out" });
    });

    expect(readLastLiveChat("user-a", CHAT)).toBeNull();
  });

  it("is dropped by a switch of account, and a row still mounted from the first account keeps nothing for the second", () => {
    const live = mountLiveChat({ chat: CHAT, folders: FOLDERS, usage: USAGE });

    signIn("user-b");

    expect(readLastLiveChat("user-a", CHAT)).toBeNull();
    expect(readLastLiveChat("user-b", CHAT)).toBeNull();

    live.rerender({
      chat: CHAT,
      folders: [liveChatFolder("/repo/other")],
      usage: { ...USAGE, contextTokens: 80_000 },
    });

    expect(readLastLiveChat("user-b", CHAT)).toBeNull();
  });

  it("is dropped with a deleted chat, and another chat's stays", () => {
    const deleted = { ...CHAT, chatId: "chat-deleted" };
    const kept = { ...CHAT, chatId: "chat-kept" };
    mountLiveChat({ chat: deleted, folders: FOLDERS, usage: null });
    mountLiveChat({ chat: kept, folders: FOLDERS, usage: null });

    evictChatTabPersistenceForChat(deleted);

    expect(readLastLiveChat("user-a", deleted)).toBeNull();
    expect(readLastLiveChat("user-a", kept)).not.toBeNull();
  });

  it("is dropped with a lost task, and another task's stays", () => {
    const lost = { ...CHAT, epicId: "epic-lost" };
    const kept = { ...CHAT, epicId: "epic-kept" };
    mountLiveChat({ chat: lost, folders: FOLDERS, usage: null });
    mountLiveChat({ chat: kept, folders: FOLDERS, usage: null });

    evictChatTabPersistenceForEpics([lost.epicId]);

    expect(readLastLiveChat("user-a", lost)).toBeNull();
    expect(readLastLiveChat("user-a", kept)).not.toBeNull();
  });

  it("reads nothing from context use alone, with no folders kept", () => {
    mountLiveChat({ chat: CHAT, folders: null, usage: USAGE });

    expect(readLastLiveChat("user-a", CHAT)).toBeNull();
  });
});
