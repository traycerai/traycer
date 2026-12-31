import { render, screen, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { ChatSearchExpandedRows } from "@/components/chat-search/chat-search-expanded-rows";
import * as query from "@/hooks/chats/use-chat-search-query";
import { mergeChatSearchExpansionPages } from "@/lib/chat-search/chat-search-results";
import { PanelFocus } from "../panel-focus";
import {
  answer,
  BOT_ID,
  EPIC_ID,
  messageMatch,
  OWNER_ID,
} from "./task-panel-bots-search-fixture";

it.each(["empty", "repeated"])(
  "returns focus to the title when the final page contains %s results",
  async (page) => {
    const match = messageMatch(BOT_ID, "user", "first hit");
    const other = messageMatch(BOT_ID, "assistant", "later hit");
    const first = answer([{ ...match, messages: [match.best] }]);
    const later = answer([{ ...other, messages: [other.best] }]);
    const read = vi.spyOn(query, "useChatSearchMessageRows");
    onTestFinished(() => {
      read.mockRestore();
    });
    function list(last: typeof first | undefined) {
      read.mockReturnValue({
        kind: "ready",
        ...mergeChatSearchExpansionPages([first, last]),
        matchCount: 2,
        loadingMore: last === undefined,
        follow: null,
        loadMoreError: null,
      });
      return (
        <div data-index="0" data-row-key={BOT_ID}>
          <button type="button">Title</button>
          <ChatSearchExpandedRows
            client={null}
            base={{
              query: "hit",
              scope: { kind: "current-task", epicId: EPIC_ID },
              tiers: null,
              roleFilter: "any",
              dateRange: null,
              harness: null,
              mode: "ranked",
            }}
            chatId={BOT_ID}
            epicId={EPIC_ID}
            ownerUserId={OWNER_ID}
            chatTitle="Title"
            best={null}
            matchCount={2}
            expanded
            variant="compact"
            lead="role"
            onOpenMessage={vi.fn()}
          />
        </div>
      );
    }

    const { container, rerender } = render(list(later));
    const focus = new PanelFocus();
    onTestFinished(focus.attach(container));
    const release = vi.fn();
    const pin = vi.fn(() => release);
    focus.commit({
      rows: [{ key: BOT_ID }],
      indexes: new Map([[BOT_ID, 0]]),
      canFocusRow: () => true,
      pin,
      supersedeWidthAnchor: vi.fn(),
      phone: () => false,
    });
    screen.getByRole("button", { name: /later hit/ }).focus();
    rerender(list(undefined));
    await waitFor(() => expect(pin).toHaveBeenCalledWith(BOT_ID));
    expect(document.activeElement).toBe(document.body);
    rerender(list(page === "empty" ? answer([]) : first));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Title" }),
      ),
    );
    expect(release).toHaveBeenCalledOnce();
  },
);
