import { beforeEach, describe, expect, it } from "vitest";
import {
  focusedUserRowClass,
  isRequestAnswerMessageId,
  isUncheckedCommandNoticeId,
  REQUEST_ANSWER_MESSAGE_PREFIX,
  sliceBlockIndicesHomedToCards,
  UNCHECKED_COMMAND_NOTICE_PREFIX,
} from "@traycer/protocol/persistence/chat-transcript/bots-view";
import type { AssistantTurnRowPlan } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  parseBlock,
  resetBlockSeq,
  steer,
  subagent,
  text,
  toolCall,
} from "./support/focused-records";

function splitPlan(
  slices: readonly (readonly number[])[],
): AssistantTurnRowPlan {
  const entries: AssistantTurnRowPlan["entries"][number][] = [];
  slices.forEach((blockIndices, chunkIndex) => {
    if (chunkIndex > 0) {
      entries.push({
        kind: "steer",
        blockIndex: (blockIndices[0] ?? 1) - 1,
      });
    }
    entries.push({
      kind: "slice",
      chunkIndex,
      blockIndices,
    });
  });
  return {
    split: slices.length > 1,
    entries,
    nextChunkIndex: slices.length,
  };
}

beforeEach(() => {
  resetBlockSeq();
});

describe("focusedUserRowClass", () => {
  it("classes a person's message as drawn and an agent's message as an exchange", () => {
    expect(
      focusedUserRowClass({
        rowId: "m-person",
        sentByAgent: false,
        personReaction: false,
      }),
    ).toBe("drawn");

    expect(
      focusedUserRowClass({
        rowId: "m-agent",
        sentByAgent: true,
        personReaction: false,
      }),
    ).toBe("exchange");
  });

  it("classes a request answer as drawn even when delivered by an agent", () => {
    expect(
      focusedUserRowClass({
        rowId: `${REQUEST_ANSWER_MESSAGE_PREFIX}x`,
        sentByAgent: true,
        personReaction: false,
      }),
    ).toBe("drawn");
  });

  it("classes a person's reaction as decoration", () => {
    expect(
      focusedUserRowClass({
        rowId: "m-react",
        sentByAgent: false,
        personReaction: true,
      }),
    ).toBe("decoration");
  });
});

describe("prefix helpers", () => {
  it("matches only ids starting with the request-answer prefix", () => {
    expect(isRequestAnswerMessageId(`${REQUEST_ANSWER_MESSAGE_PREFIX}x`)).toBe(
      true,
    );
    expect(isRequestAnswerMessageId("m-1")).toBe(false);
    expect(
      isRequestAnswerMessageId(`prefix-${REQUEST_ANSWER_MESSAGE_PREFIX}x`),
    ).toBe(false);
  });

  it("matches only ids starting with the unchecked-command notice prefix", () => {
    expect(
      isUncheckedCommandNoticeId(`${UNCHECKED_COMMAND_NOTICE_PREFIX}call-1`),
    ).toBe(true);
    expect(isUncheckedCommandNoticeId("notice-1")).toBe(false);
    expect(
      isUncheckedCommandNoticeId(`prefix-${UNCHECKED_COMMAND_NOTICE_PREFIX}1`),
    ).toBe(false);
  });
});

describe("sliceBlockIndicesHomedToCards", () => {
  it("returns an empty map when the turn is not split", () => {
    const blocks = [
      parseBlock(subagent({ blockId: "card-1" })),
      parseBlock(text({ blockId: "child-1", parentBlockId: "card-1" })),
    ];
    const homed = sliceBlockIndicesHomedToCards(splitPlan([[0, 1]]), blocks);
    expect(homed.size).toBe(0);
  });

  it("homes a child that arrives after a steer into its card's slice", () => {
    const blocks = [
      parseBlock(subagent({ blockId: "card-1" })),
      parseBlock(steer({ blockId: "steer-1" })),
      parseBlock(text({ blockId: "child-1", parentBlockId: "card-1" })),
      parseBlock(text({ blockId: "top-2" })),
    ];
    const homed = sliceBlockIndicesHomedToCards(
      splitPlan([[0], [2, 3]]),
      blocks,
    );
    expect(homed.get(0)).toEqual([0, 2]);
    expect(homed.get(1)).toEqual([3]);
  });

  it("homes nested subagent children to the outermost card's slice", () => {
    const blocks = [
      parseBlock(subagent({ blockId: "outer" })),
      parseBlock(steer({ blockId: "steer-1" })),
      parseBlock(subagent({ blockId: "inner", parentBlockId: "outer" })),
      parseBlock(steer({ blockId: "steer-2" })),
      parseBlock(text({ blockId: "leaf", parentBlockId: "inner" })),
    ];
    const homed = sliceBlockIndicesHomedToCards(
      splitPlan([[0], [2], [4]]),
      blocks,
    );
    expect(homed.get(0)).toEqual([0, 2, 4]);
    expect(homed.get(1)).toEqual([]);
    expect(homed.get(2)).toEqual([]);
  });

  it("stops when parentBlockId forms a cycle", () => {
    const blocks = [
      parseBlock(toolCall({ blockId: "a", parentBlockId: "b" })),
      parseBlock(steer({ blockId: "steer-1" })),
      parseBlock(toolCall({ blockId: "b", parentBlockId: "a" })),
    ];
    const homed = sliceBlockIndicesHomedToCards(splitPlan([[0], [2]]), blocks);
    expect(homed.get(0)).toEqual([2]);
    expect(homed.get(1)).toEqual([0]);
  });

  it("does not treat a non-renderable subagent as a card", () => {
    const blocks = [
      parseBlock(
        subagent({ blockId: "pseudo", task: "   ", progressUpdates: [] }),
      ),
      parseBlock(steer({ blockId: "steer-1" })),
      parseBlock(text({ blockId: "child-1", parentBlockId: "pseudo" })),
    ];
    const homed = sliceBlockIndicesHomedToCards(splitPlan([[0], [2]]), blocks);
    expect(homed.size).toBe(0);
  });
});
