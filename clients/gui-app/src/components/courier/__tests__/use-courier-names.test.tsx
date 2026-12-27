/**
 * Which ids `idsNamed` sends the host for the names a search finds, over a real
 * open task and its chat records.
 */
import "../../../../__tests__/test-browser-apis";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { CHAT_FIND_MAX_IDS } from "@traycer/protocol/host/chat-find/schemas";
import {
  CourierChatScopeContext,
  type CourierChatScope,
} from "@/components/courier/courier-chat-scope";
import { useCourierNames } from "@/components/courier/use-courier-names";
import {
  chatProjection,
  coolAllEpics,
  rowAhead,
  warmEpic,
  warmEpicAhead,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const TASK = "names-task";
const BOT = "bot-chat";

const SCOPE: CourierChatScope = {
  taskId: TASK,
  chatId: BOT,
  hostId: "host-a",
  botChatId: BOT,
  botName: "Deploy bot",
  botTitle: "Deploy bot",
  canCreateThread: true,
};

afterEach(() => {
  cleanup();
  coolAllEpics();
});

function bot(
  id: string,
  title: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return chatProjection(id, { title, chatKind: "bot", ...overrides });
}

function thread(
  id: string,
  title: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return chatProjection(id, {
    title,
    chatKind: "thread",
    threadOf: BOT,
    ...overrides,
  });
}

/** `idsNamed` as the bot's chat reads it, in a task holding `chats`. */
function idsNamedIn(
  chats: ReadonlyArray<ChatProjection>,
): (query: string, matchCase: boolean) => string[] {
  warmEpic(TASK, [bot(BOT, "Deploy bot", {}), ...chats]);
  return idsNamedInOpenTask();
}

function idsNamedInOpenTask(): (query: string, matchCase: boolean) => string[] {
  const handle = __getOpenEpicRegistryForTests().peek(TASK);
  if (handle === null) throw new Error("task is not warm");
  const { result } = renderHook(() => useCourierNames(), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <EpicSessionContext value={handle}>
        <CourierChatScopeContext value={SCOPE}>
          {props.children}
        </CourierChatScopeContext>
      </EpicSessionContext>
    ),
  });
  return (query, matchCase) => result.current().idsNamed({ query, matchCase });
}

describe("idsNamed", () => {
  it("sends every chat a line would call by the name, another bot's threads by that bot's", () => {
    const idsNamed = idsNamedIn([
      bot("release-bot", "Release helper", { updatedAt: 3 }),
      thread("release-bot-thread", "Side notes", {
        threadOf: "release-bot",
        updatedAt: 2,
      }),
      bot("atlas", "Atlas", { updatedAt: 1 }),
      chatProjection("worker", { title: "Release worker", parentId: BOT }),
    ]);

    expect(idsNamed("release", false)).toEqual([
      "release-bot",
      "release-bot-thread",
    ]);
    expect(idsNamed("release", true)).toEqual([]);
  });

  it("sends the message threads started from once when a chip has the title", () => {
    const idsNamed = idsNamedIn([
      thread("asked", "Rollback plan", { anchorMessageId: "message-1" }),
      thread("again", "Rollback steps", { anchorMessageId: "message-1" }),
    ]);

    // A line can name a thread itself too, so its own id is asked for as well.
    expect(idsNamed("rollback", false)).toEqual([
      "asked",
      "message-1",
      "again",
    ]);
  });

  it("finds a chat that came ahead of the task's list", () => {
    warmEpicAhead(TASK, [
      rowAhead(BOT, { title: "Deploy bot" }),
      rowAhead("release-bot", { title: "Release helper" }),
    ]);

    expect(idsNamedInOpenTask()("release", false)).toEqual(["release-bot"]);
  });

  it("finds a chat by a name of two letters", () => {
    const idsNamed = idsNamedIn([thread("qa", "QA", {})]);

    expect(idsNamed("QA", false)).toEqual(["qa"]);
  });

  it("sends the chats last written in first, up to the request's cap", () => {
    const oldestFirst = Array.from(
      { length: CHAT_FIND_MAX_IDS + 2 },
      (_, index) =>
        bot(`release-${index}`, `Release ${index}`, { updatedAt: index }),
    );
    const idsNamed = idsNamedIn(oldestFirst);

    expect(idsNamed("release", false)).toEqual(
      oldestFirst
        .toReversed()
        .slice(0, CHAT_FIND_MAX_IDS)
        .map((chat) => chat.id),
    );
  });

  it("sends a bot before the newer threads lines call by its name", () => {
    const threads = Array.from({ length: CHAT_FIND_MAX_IDS + 1 }, (_, index) =>
      thread(`side-${index}`, `Side ${index}`, {
        threadOf: "release-bot",
        updatedAt: index + 1,
      }),
    );
    const idsNamed = idsNamedIn([
      bot("release-bot", "Release helper", { updatedAt: 0 }),
      ...threads,
    ]);

    expect(idsNamed("release", false)).toEqual([
      "release-bot",
      ...threads
        .toReversed()
        .slice(0, CHAT_FIND_MAX_IDS - 1)
        .map((chat) => chat.id),
    ]);
  });
});
