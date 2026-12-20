import { describe, expect, it } from "vitest";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { siblingThreadCuts } from "@/components/courier/courier-sibling-threads";
import type { ChatMessage } from "@/stores/composer/chat-store";

function assistant(
  id: string,
  persistentMessageId: string,
  status: "finished" | "running",
): ChatMessage {
  return {
    ...makeMessageAt(1, "assistant", 1),
    id,
    completedAt: status === "finished" ? 2 : null,
    persistentMessageId,
    runState: status === "finished" ? null : "running",
  };
}

function user(id: string): ChatMessage {
  return { ...makeMessageAt(1, "user", 1), id };
}

describe("siblingThreadCuts", () => {
  it("cuts a finished assistant turn at its persistent message and withholds a running turn", () => {
    expect(
      siblingThreadCuts([
        assistant("assistant:T", "p-T", "finished"),
        assistant("assistant:U", "p-U", "running"),
      ]),
    ).toEqual(new Map([["assistant:T", "p-T"]]));
  });

  it("uses an assistant row's own finished message when its id has no turn key", () => {
    expect(
      siblingThreadCuts([
        assistant("message-row", "p-row", "finished"),
        assistant("running-row", "p-running", "running"),
      ]),
    ).toEqual(new Map([["message-row", "p-row"]]));
  });

  it("does not give a trailing steer a cut before the next turn", () => {
    const question = user("user:q");
    const firstTurn = assistant("assistant:T", "p-T", "finished");
    const steer = user("steer:s1");
    const nextQuestion = user("user:q2");
    const nextTurn = assistant("assistant:T2", "p-T2", "finished");

    expect(
      siblingThreadCuts([question, firstTurn, steer, nextQuestion, nextTurn]),
    ).toEqual(
      new Map([
        ["assistant:T", "p-T"],
        ["assistant:T2", "p-T2"],
      ]),
    );
  });

  it("gives an adjacent autonomous wake only its own turn's cut", () => {
    const question = user("user:q");
    const firstTurn = assistant("assistant:T", "p-T", "finished");
    const steer = user("steer:s1");
    const wake = assistant("assistant:W", "p-W", "finished");

    expect(siblingThreadCuts([question, firstTurn, steer, wake])).toEqual(
      new Map([
        ["assistant:T", "p-T"],
        ["assistant:W", "p-W"],
      ]),
    );
  });

  it("gives both slices of a steered turn the final slice's cut and none to the steer", () => {
    const firstSlice: ChatMessage = {
      ...assistant("assistant:T:part:0", "p-T", "running"),
      completedAt: null,
      runState: null,
    };
    const steer = user("steer:s1");
    const finalSlice = assistant("assistant:T:part:1", "p-T", "finished");

    expect(siblingThreadCuts([firstSlice, steer, finalSlice])).toEqual(
      new Map([
        ["assistant:T:part:0", "p-T"],
        ["assistant:T:part:1", "p-T"],
      ]),
    );
  });

  it("withholds every slice of a turn while its final slice is running", () => {
    const firstSlice: ChatMessage = {
      ...assistant("assistant:T:part:0", "p-T", "running"),
      completedAt: null,
      runState: null,
    };
    const steer = user("steer:s1");
    const finalSlice = assistant("assistant:T:part:1", "p-T", "running");

    expect(siblingThreadCuts([firstSlice, steer, finalSlice])).toEqual(
      new Map(),
    );
  });

  it("skips non-assistant rows", () => {
    const system = { ...makeMessageAt(1, "system", 1), id: "system:notice" };
    const person = user("user:q");
    const bot = assistant("assistant:T", "p-T", "finished");

    expect(siblingThreadCuts([system, person, bot])).toEqual(
      new Map([["assistant:T", "p-T"]]),
    );
  });
});
