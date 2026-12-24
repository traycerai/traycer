/**
 * Every bubble holds the chat tile's jump to a block, so the tile hands one
 * function for the life of the chat, and it reaches blocks that arrived after
 * it was handed out.
 */
import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import type { Message } from "@traycer/protocol/persistence/epic/messages";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import type { ScrollToChatBlock } from "@/components/chat/chat-scroll-to-block";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { emitMessages, openTile, PLAIN } from "./chat-tile-old-history-harness";
import {
  assistantRecord,
  botSend,
  opening,
} from "./chat-tile-courier-reactions-fixtures";

/** The jump each bubble was handed, in render order. */
const handed = vi.hoisted((): Array<ScrollToChatBlock | null> => []);

vi.mock("@/components/chat/chat-scroll-to-block", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/components/chat/chat-scroll-to-block")
    >();
  return {
    ...actual,
    useScrollToChatBlock: (): ScrollToChatBlock | null => {
      const jump = actual.useScrollToChatBlock();
      handed.push(jump);
      return jump;
    },
  };
});

const LATER_BLOCK_ID = "later-command";

/** A turn that arrives after the first bubble, holding a command. */
function laterTurn(): Message {
  return assistantRecord("message-later", 300, [
    {
      type: "tool_call",
      blockId: LATER_BLOCK_ID,
      toolName: "Bash",
      status: "streaming",
      timestamp: 300,
      error: null,
    },
  ]);
}

function openedBlocks(): ReadonlyArray<string> {
  return [...useToolOpenStore.getState().openIds].filter((id) =>
    id.endsWith(LATER_BLOCK_ID),
  );
}

beforeEach(() => {
  resetQueueEditTileTest();
  handed.length = 0;
  useToolOpenStore.setState({ openIds: new Set() });
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
});
afterEach(() => {
  cleanUpQueueEditTileTest();
});

describe("the chat tile's jump to a block", () => {
  it("is one function as messages change, and reaches a block that arrived after it was handed out", async () => {
    await openTile({ version: 1, state: "new" }, PLAIN);
    emitMessages([opening(), botSend()]);
    await settleLegendList();
    const jump = handed.at(-1);
    if (jump === undefined || jump === null) {
      throw new Error("expected a bubble to hold the jump");
    }

    emitMessages([opening(), botSend(), laterTurn()]);
    await settleLegendList();
    act(() => {
      jump(LATER_BLOCK_ID, "tool");
    });
    await settleLegendList();

    expect(openedBlocks()).toHaveLength(1);
    expect(new Set(handed)).toEqual(new Set([jump]));
  });
});
