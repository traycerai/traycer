import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useOwningBotKey } from "@/hooks/bot-connectors/use-owning-bot-key";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";

const EPIC = "epic-owning-bot";

beforeEach(() => {
  warmEpic(EPIC, [
    chatProjection("bot", { userId: "owner-1", chatKind: "bot" }),
    chatProjection("thread", { userId: "owner-1", threadOf: "bot" }),
    chatProjection("worker", { userId: "owner-1", parentId: "bot" }),
    chatProjection("about-a-spec", {
      userId: "owner-1",
      parentId: "spec",
      parentKind: "artifact",
    }),
  ]);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
});

function keyFor(chatId: string) {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC);
  if (handle === null) throw new Error("epic handle not warm");
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <EpicSessionContext value={handle}>{props.children}</EpicSessionContext>
  );
  return renderHook(() => useOwningBotKey({ epicId: EPIC, chatId }), {
    wrapper,
  }).result.current;
}

describe("useOwningBotKey", () => {
  it.each(["bot", "thread", "worker"])(
    "gives the bot's key in its %s chat",
    (chatId) => {
      expect(keyFor(chatId)).toEqual({
        taskId: EPIC,
        botOwnerKey: "owner-1",
        botChatId: "bot",
      });
    },
  );

  it("is null in a chat that is in no bot", () => {
    expect(keyFor("about-a-spec")).toBeNull();
  });
});
