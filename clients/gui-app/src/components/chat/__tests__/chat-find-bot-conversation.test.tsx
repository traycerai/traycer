import { act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { TileFindAdapter } from "@/stores/tile-find";
import {
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  proseRow,
  scene,
  sendTool,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

const PEER_CARD = {
  ...sendTool("send-peer", "Tell the harbour crew"),
  toolName: "Bash",
  inputSummary: "grep harbour",
  agentMessageSend: null,
};

const ROWS: readonly ChatMessage[] = [
  userRow(0, "Is the harbour open?", 100),
  proseRow(1, "Private harbour note", 200, false),
  {
    ...bubbleRow(2, "The harbour opens at noon.", 300, false),
    segments: [PEER_CARD, sendTool("send-2", "The harbour opens at noon.")],
  },
  bubbleRow(3, "Anything else?", 400, false),
];

async function openFind(courierSkin: boolean): Promise<TileFindAdapter> {
  let registered: TileFindAdapter | null = null;
  mount({
    ...scene(null, ROWS),
    courierSkin,
    tileFind: {
      tileInstanceId: "instance-fold",
      registerAdapter: (adapter) => {
        registered = adapter;
        return () => undefined;
      },
    },
  });
  await settle();
  const adapter = registered as TileFindAdapter | null;
  if (adapter === null) throw new Error("the list registered no find");
  return adapter;
}

function activeUnit(adapter: TileFindAdapter): HTMLElement | null {
  const { activeUnitId } = adapter.getSnapshot();
  return activeUnitId === null
    ? null
    : document.querySelector<HTMLElement>(
        `[data-chat-find-unit="${activeUnitId}"]`,
      );
}

describe("find in a bot's conversation", () => {
  it("counts the bubbles on screen alone, and lands on the bot's own", async () => {
    const adapter = await openFind(true);

    await act(async () => {
      await adapter.search({
        requestId: 1,
        query: "harbour",
        matchCase: false,
      });
    });
    await settle();

    expect(adapter.getSnapshot()).toMatchObject({ current: 1, total: 2 });
    expect(activeUnit(adapter)?.textContent).toContain("Is the harbour open?");

    await act(async () => {
      await adapter.next();
    });
    await settle();

    expect(adapter.getSnapshot()).toMatchObject({ current: 2, total: 2 });
    expect(activeUnit(adapter)?.textContent).toContain(
      "The harbour opens at noon.",
    );
  });

  it("still finds everything the Detailed view draws", async () => {
    const adapter = await openFind(false);

    await act(async () => {
      await adapter.search({
        requestId: 1,
        query: "harbour",
        matchCase: false,
      });
    });

    expect(adapter.getSnapshot().total).toBe(4);
  });
});
