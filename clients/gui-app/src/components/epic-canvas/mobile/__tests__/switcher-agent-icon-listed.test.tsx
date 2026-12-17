/**
 * The phone switcher's idle icon for a chat whose harness only the host's list
 * row names, over a real open-epic store.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatRecordSummaryV17 } from "@traycer/protocol/host/epic/chat-records";
import { SwitcherAgentIcon } from "@/components/epic-canvas/mobile/switcher-agent-icon";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import {
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { NotificationIndicatorsProvider } from "@/components/notifications/notification-indicators-provider";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { chatListRow } from "@/lib/registries/test-support/record-list-rows";

const EPIC_ID = "epic-switcher-listed";
const CHAT_ID = "chat-1";

function listedRow(
  chatId: string,
  harness: string | null,
): ChatRecordSummaryV17 {
  return {
    ...chatListRow(chatId, "Builder", 1),
    ownerUserId: "user-a",
    originHostId: "host-a",
    runSettingsSummary: harness,
  };
}

function handle() {
  const held = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (held === null) throw new Error("the task is not warm");
  return held;
}

/** The mark `HarnessIcon` draws for `harnessId`, as markup. */
function harnessMark(harnessId: string): string {
  const { container } = render(
    <HarnessIcon harnessId={harnessId} className="size-4" />,
  );
  return container.innerHTML;
}

function renderIcon(chatId: string): HTMLElement {
  const { container } = render(
    <NotificationIndicatorsProvider indicators={{ epics: {}, chats: {} }}>
      <EpicSessionContext value={handle()}>
        <SwitcherAgentIcon epicId={EPIC_ID} nodeId={chatId} />
      </EpicSessionContext>
    </NotificationIndicatorsProvider>,
  );
  return container;
}

beforeEach(() => {
  warmEpic(EPIC_ID, []);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
});

describe("<SwitcherAgentIcon /> for a listed chat", () => {
  it("wears the harness mark its row names when idle", async () => {
    act(() => {
      handle()
        .store.getState()
        .applyChatRecords([listedRow(CHAT_ID, "codex")], null);
    });
    const expected = harnessMark("codex");
    cleanup();

    const container = renderIcon(CHAT_ID);

    await waitFor(() => {
      expect(container.querySelector("svg")?.outerHTML).toBe(expected);
    });
  });

  it("wears the glyph of a chat listed with no harness for an id this build does not know", () => {
    act(() => {
      handle()
        .store.getState()
        .applyChatRecords(
          [
            listedRow("chat-none", null),
            listedRow("chat-future", "future-harness"),
          ],
          null,
        );
    });
    const generic = renderIcon("chat-none").querySelector("svg")?.outerHTML;
    cleanup();

    const drawn = renderIcon("chat-future").querySelector("svg")?.outerHTML;

    expect(generic).toBeDefined();
    expect(drawn).toBe(generic);
  });
});
