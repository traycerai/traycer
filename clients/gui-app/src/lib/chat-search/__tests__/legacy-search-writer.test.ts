import { afterEach, expect, it } from "vitest";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type { ChatSearchMessageMatch } from "@traycer/protocol/host/chat-search/schemas";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { chatSearchRoleLabels } from "@/lib/chat-search/chat-search-results";
import { withKnownWriters } from "@/lib/chat-search/legacy-search-writer";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  openRequestSession,
  OWNER_ACCESS,
  REQUEST_IDS,
  seatRequests,
} from "@/stores/chats/__tests__/request-test-support";

afterEach(() => {
  getChatSessionRegistry().disposeAll();
  coolAllEpics();
});

it("uses the matching loaded message or its service for hits from an old host", () => {
  const { epicId, chatId, userId } = REQUEST_IDS;
  const hostId = "host-a";
  const provider = "discord";
  warmEpic(epicId, [
    chatProjection(chatId, {
      userId,
      hostId,
      chatKind: "thread",
      threadOf: "bot",
      external: { provider, conversationId: "c", title: "Help", url: null },
    }),
  ]);
  const session = openRequestSession(true);
  getChatSessionRegistry().acquire(
    { epicId, chatId, hostId, scopeKey: "test" },
    () => session.handle,
  );
  seatRequests(session, OWNER_ACCESS, []);
  const loaded = {
    role: "user",
    messageId: "loaded",
    sender: { type: "user", userId },
    message: {
      kind: "external",
      sender: { provider, displayName: "Mia Chen" },
      content: { type: "doc", content: [] },
      replyable: true,
      late: false,
    },
    timestamp: 1,
    sessionAnchor: null,
  } satisfies OpenMessage;
  session.handle.store.setState({
    messages: [
      loaded,
      {
        ...loaded,
        messageId: "quoted",
        message: { ...loaded.message, textAuthor: { displayName: "Ali" } },
      },
      {
        ...loaded,
        messageId: "unnamed",
        message: { ...loaded.message, textAuthor: { displayName: null } },
      },
      {
        role: "user",
        messageId: "old",
        sender: { type: "user", userId },
        message: {
          kind: "external",
          sender: { provider: "slack", displayName: "U123", accountId: "U123" },
          content: { type: "doc", content: [] },
          replyable: true,
          late: false,
        },
        timestamp: 1,
        sessionAnchor: null,
      },
      {
        role: "user",
        messageId: "bot",
        sender: {
          type: "agent",
          harnessId: "claude",
          agentId: "agent-1",
          displayName: "Release bot",
          reply: { expectsReply: false },
          inReplyTo: null,
        },
        message: {
          kind: "agent",
          fromAgentId: "agent-1",
          senderTitle: null,
          senderHarnessId: null,
          reply: { expectsReply: false },
          content: { type: "doc", content: [] },
        },
        timestamp: 2,
        sessionAnchor: null,
      },
    ],
  });
  const best: ChatSearchMessageMatch["best"] = {
    messageId: "loaded",
    tier: "user",
    interAgent: false,
    createdAt: 1,
    truncated: false,
    snippet: { text: "hello", highlights: [] },
  };
  const match: ChatSearchMessageMatch = {
    epicId,
    chatId,
    ownerUserId: userId,
    title: "Help",
    lifecycleState: "active",
    updatedAt: 1,
    mark: null,
    matchCount: 6,
    best,
    messages: [
      best,
      { ...best, messageId: "quoted" },
      { ...best, messageId: "unnamed" },
      { ...best, messageId: "unloaded" },
      { ...best, messageId: "old" },
      { ...best, messageId: "bot", interAgent: true },
    ],
  };
  const resolved = withKnownWriters(match, hostId);
  expect(chatSearchRoleLabels(resolved.best).short).toBe("Mia Chen");
  expect(
    resolved.messages.map((hit) => chatSearchRoleLabels(hit).short),
  ).toEqual(["Mia Chen", "Ali", "Discord", "Discord", "Slack", "Release bot"]);
  expect(
    chatSearchRoleLabels(withKnownWriters(match, "elsewhere").best).short,
  ).toBe("Message");
  expect(
    chatSearchRoleLabels(
      withKnownWriters({ ...match, ownerUserId: "other" }, hostId).best,
    ).short,
  ).toBe("Message");
});
