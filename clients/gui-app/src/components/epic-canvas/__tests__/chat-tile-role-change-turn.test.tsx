import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import {
  setLegendListScrollContainerScrollHeightOverride,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import {
  chatHarness,
  cleanUpQueueEditTileTest,
  emitPendingQuestion,
  hostState,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { assistantRecord } from "./chat-tile-courier-reactions-fixtures";
import { textBlock } from "./chat-tile-focused-jump-scene";
import { publishChats } from "./chat-tile-old-history-harness";
import {
  applyWord,
  emitRoleChangeMessages,
  hostSays,
  openAs,
} from "./chat-tile-role-change-harness";

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = true;
  setLegendListScrollContainerScrollHeightOverride(700);
});

afterEach(() => {
  cleanUpQueueEditTileTest();
});

async function answer(
  content: string,
  revision: number,
  role: "bot" | "worker",
): Promise<void> {
  const message = assistantRecord("1", revision, [
    textBlock(content, revision),
  ]);
  emitRoleChangeMessages([message], {
    chatRole: { kind: role === "worker" ? "agent" : "bot" },
    accessVerdict:
      role === "worker"
        ? { kind: "refused", code: "agent" }
        : { kind: "allowed" },
    history: {
      value: {
        version: 1,
        state: role === "worker" ? "new" : "unfolded",
      },
      revision,
    },
  });
  await settleLegendList();
  expect(await screen.findByText(`Working on ${content}.`)).not.toBeNull();
}

describe("role changes during a running turn", () => {
  it("lets the full interview submit after only the list says worker", async () => {
    await openAs("bot");
    emitPendingQuestion("Which one?");
    await screen.findByRole("region", {
      name: "Question from the agent",
    });

    expect(screen.getByTestId("composer-editor")).not.toBeNull();
    applyWord("list", "worker", 4);
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    const interview = await screen.findByRole("region", { name: "Interview" });
    const optionA = within(interview).getByRole("button", { name: /Option A/ });
    expect(optionA.hasAttribute("disabled")).toBe(false);
    fireEvent.click(optionA);
    fireEvent.click(within(interview).getByRole("button", { name: /^Submit/ }));
    await waitFor(() => expect(chatHarness.sent).toHaveLength(1));
    expect(chatHarness.sent[0]).toMatchObject({
      kind: "interviewAnswer",
      blockId: "question-1",
      answers: [{ values: ["Option A"] }],
    });
  });

  it("closes the full interview when the role says worker", async () => {
    await openAs("bot");
    emitPendingQuestion("Which one?");
    await screen.findByRole("region", { name: "Question from the agent" });
    hostSays({ kind: "agent" }, { kind: "refused", code: "agent" });
    const interview = await screen.findByRole("region", {
      name: "Interview",
    });
    expect(
      within(interview)
        .getByRole("button", { name: /^Submit/ })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(interview)
        .getByRole("button", { name: /^Skip/ })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("keeps Stop on the same turn and grows its answer through the role, list, and history words", async () => {
    await openAs("worker");
    await answer("the migration", 1, "worker");
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    applyWord("role", "bot", 4);
    expect(screen.getByTestId("composer-editor")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Stop" })).not.toBeNull();
    expect(screen.getByText("Working on the migration.")).not.toBeNull();
    await answer("the migration now", 2, "bot");
    applyWord("list", "bot", 5);
    expect(screen.getByRole("button", { name: "Stop" })).not.toBeNull();
    await answer("the migration now today", 3, "bot");
    applyWord("history", "bot", 6);
    expect(screen.getByRole("button", { name: "Stop" })).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));

    const stopped = chatHarness.sent.at(-1);
    expect(stopped).toMatchObject({ kind: "stop", turnId: "turn-1" });
    expect(
      screen.getByText("Working on the migration now today."),
    ).not.toBeNull();
  });

  it("keeps Stop on the same turn after the worker moves under another bot", async () => {
    await openAs("worker");
    publishChats(
      [
        {
          chatId: "chat-1",
          chatKind: "agent",
          parentChatId: "bot-a",
          parentKind: "chat",
          oldHistory: { version: 1, state: "new" },
        },
        { chatId: "bot-a", title: "Bot A", chatKind: "bot" },
        { chatId: "bot-b", title: "Bot B", chatKind: "bot" },
      ],
      4,
    );
    expect(screen.getByRole("button", { name: /Bot A/ })).not.toBeNull();
    publishChats(
      [
        {
          chatId: "chat-1",
          chatKind: "agent",
          parentChatId: "bot-b",
          parentKind: "chat",
          oldHistory: { version: 1, state: "new" },
        },
        { chatId: "bot-a", title: "Bot A", chatKind: "bot" },
        { chatId: "bot-b", title: "Bot B", chatKind: "bot" },
      ],
      5,
    );

    expect(screen.getByRole("button", { name: /Bot B/ })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Stop" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));

    expect(chatHarness.sent.at(-1)).toMatchObject({
      kind: "stop",
      turnId: "turn-1",
    });
  });
});
