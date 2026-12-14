import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ChatUserMessageContent } from "@/components/chat/chat-user-message-content";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";

const EPIC_ID = "epic-mention-marks";
const OTHER_EPIC_ID = "epic-mention-marks-other";

afterEach(() => {
  cleanup();
  coolAllEpics();
});

function renderMention(epicId: string, chatId: string, open: boolean): void {
  warmEpic(EPIC_ID, [
    chatProjection("bot", { chatKind: "bot" }),
    chatProjection("thread", { chatKind: "thread", threadOf: "bot" }),
    chatProjection("worker", { chatKind: "agent", parentId: "bot" }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  function Session(props: { readonly children: ReactNode }): ReactNode {
    return open ? (
      <EpicSessionContext.Provider value={handle}>
        {props.children}
      </EpicSessionContext.Provider>
    ) : (
      props.children
    );
  }
  render(
    <ChatUserMessageContent
      openMentions={false}
      content={`Ask @chat:${epicId}/${chatId} to look.`}
      attachments={[]}
    />,
    { wrapper: Session },
  );
}

function staticGlyph(): Element | null {
  return document.querySelector("[data-composer-chip='mention'] svg");
}

describe("a plain-text chat mention in a sent message", () => {
  it("draws a bot's mascot in the open task", () => {
    renderMention(EPIC_ID, "bot", true);
    expect(screen.queryByTestId("bot-mascot-bot")).not.toBeNull();
  });

  it("draws a thread's mark in the open task", () => {
    renderMention(EPIC_ID, "thread", true);
    expect(screen.queryByTestId("thread-mark")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-thread")).toBeNull();
  });

  it("draws a worker's mark in the open task", () => {
    renderMention(EPIC_ID, "worker", true);
    expect(screen.queryByTestId("worker-mark")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-worker")).toBeNull();
  });

  it("keeps the static chat glyph for a chat of another task", () => {
    renderMention(OTHER_EPIC_ID, "bot", true);
    expect(screen.queryByTestId("bot-mascot-bot")).toBeNull();
    expect(staticGlyph()).not.toBeNull();
  });

  it("keeps the static chat glyph outside an open task", () => {
    renderMention(EPIC_ID, "bot", false);
    expect(screen.queryByTestId("bot-mascot-bot")).toBeNull();
    expect(staticGlyph()).not.toBeNull();
  });
});
