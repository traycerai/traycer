import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useIsCourierChat } from "@/components/courier/use-courier-chat";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { noteChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const EPIC_ID = "epic-courier-view";
const HOST = "host-a";
const CHAT = "chat-1";

afterEach(() => {
  cleanup();
  coolAllEpics();
});

function Probe(): string {
  return useIsCourierChat(CHAT) ? "conversation" : "classic";
}

/** The view a top-level chat of the task opens in. */
function viewOf(chat: Partial<ChatProjection>): string | null {
  warmEpic(EPIC_ID, [chatProjection(CHAT, { hostId: HOST, ...chat })]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  const { container } = render(
    <EpicSessionContext value={handle}>
      <Probe />
    </EpicSessionContext>,
  );
  return container.textContent;
}

describe("useIsCourierChat", () => {
  it("opens a stated bot as a conversation", () => {
    expect(viewOf({ chatKind: "bot" })).toBe("conversation");
  });

  it("opens a top-level chat with no stated kind in the classic view", () => {
    expect(viewOf({})).toBe("classic");
  });

  it("opens a chat with no stated kind that this window made as a conversation", () => {
    noteChatCreatedHere(CHAT);

    expect(viewOf({})).toBe("conversation");
  });
});
