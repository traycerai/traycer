import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CourierChatScope } from "@/components/courier/courier-chat-scope";
import { CourierThreadChip } from "@/components/courier/courier-thread-chips";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";

const EPIC_ID = "epic-thread-chip-removed";
const HOST_ID = "host-1";
const BOT_ID = "bot-1";
const ANCHOR_ID = "anchor-1";

const SCOPE: CourierChatScope = {
  taskId: EPIC_ID,
  chatId: BOT_ID,
  hostId: HOST_ID,
  botChatId: BOT_ID,
  botName: "Bot",
  botTitle: null,
  canCreateThread: false,
};

function thread(
  id: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return chatProjection(id, {
    title: id,
    hostId: HOST_ID,
    chatKind: "thread",
    threadOf: BOT_ID,
    anchorMessageId: ANCHOR_ID,
    ...overrides,
  });
}

function renderChip(threads: ReadonlyArray<ChatProjection>): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT_ID, { title: "Bot", hostId: HOST_ID, chatKind: "bot" }),
    ...threads,
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST_ID);
  render(
    <EpicSessionContext value={handle}>
      <CourierThreadChip
        scope={SCOPE}
        anchorId={ANCHOR_ID}
        anchorText="anchor"
        align="start"
      />
    </EpicSessionContext>,
  );
}

afterEach(() => {
  cleanup();
  coolAllEpics();
});

describe("the thread chip under a bot message", () => {
  it("shows the thread started from the message", () => {
    renderChip([thread("thread-live", {})]);

    expect(screen.getByTestId("courier-thread-chip").textContent).toContain(
      "thread-live",
    );
  });

  it("shows no chip for a thread whose start was deleted, though a message now holds its id", () => {
    renderChip([
      thread("thread-removed", { anchorRemovedAt: 1_700_000_000_000 }),
    ]);

    expect(screen.queryByTestId("courier-thread-chip")).toBeNull();
  });

  it("shows the live thread, never the removed one, when both name the message's id", () => {
    renderChip([
      thread("thread-removed", {
        anchorRemovedAt: 1_700_000_000_000,
        createdAt: 1,
      }),
      thread("thread-live", { createdAt: 2 }),
    ]);

    expect(screen.getByTestId("courier-thread-chip").textContent).toContain(
      "thread-live",
    );
    expect(screen.getByTestId("courier-thread-chip").textContent).not.toContain(
      "thread-removed",
    );
  });
});
