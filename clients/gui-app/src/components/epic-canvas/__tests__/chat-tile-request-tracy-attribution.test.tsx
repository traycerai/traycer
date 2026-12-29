import "./chat-tile-call-stubs";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  choiceField,
  questionInput,
  settlement,
  stampOf,
} from "@/stores/chats/__tests__/request-test-support";
import { layout } from "./chat-tile-call-mock-state";
import { assistantRecord } from "./chat-tile-courier-reactions-fixtures";
import {
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";

beforeEach(() => {
  resetQueueEditTileTest();
  layout.phone = false;
  layout.keyboardUp = false;
});

afterEach(cleanUpQueueEditTileTest);

async function showSettledCard(
  kind: "question" | "permission",
  throughTracy: boolean,
): Promise<void> {
  renderChatTile();
  await screen.findByText("Host chat content");
  const input = questionInput("Region", [choiceField("region", {})]);
  const result = settlement({
    outcome: kind === "question" ? "answered" : "denied",
    by: "owner",
    byName: "Mia Chen",
    byUserId: "user-mia",
    answers:
      kind === "question"
        ? [{ fieldId: "region", value: { optionIds: ["a"], text: null } }]
        : [],
    ...(throughTracy ? { via: "assistant" as const } : {}),
  });
  const stamp = stampOf(
    "request-1",
    kind === "question" ? input : null,
    result,
  );
  const base = {
    blockId: "request-block",
    status: "completed",
    timestamp: 100,
    request: stamp,
  };
  const block =
    kind === "question"
      ? { ...base, type: "tool_call", toolName: "AskUserQuestion", error: null }
      : {
          ...base,
          type: "approval",
          toolName: "bash",
          description: null,
          inputSummary: "deploy",
          inputDetail: { kind: "command", command: "deploy" },
          decision: { approved: false, reason: null },
        };
  const turn = assistantRecord("request-turn", 100, [block]);
  const callbacks = chatHarness.callbacks();
  act(() => {
    emitChatSnapshot(
      {
        ...callbacks,
        onSnapshot: (frame) =>
          callbacks.onSnapshot({
            ...frame,
            snapshot: {
              ...frame.snapshot,
              chat: {
                ...frame.snapshot.chat,
                messages: [...frame.snapshot.chat.messages, turn],
              },
            },
          }),
      },
      "owner",
      [],
    );
  });
  await settleLegendList();
}

describe.each([
  { form: "desktop", phone: false },
  { form: "phone", phone: true },
])("settled requests on $form", ({ phone }) => {
  it.each(["question", "permission"] as const)(
    "shows Tracy beside the person on a collapsed and opened %s card",
    async (kind) => {
      layout.phone = phone;
      await showSettledCard(kind, true);
      const marker = await screen.findByText("Answered through Tracy");
      const card = marker.closest("[data-settled]");
      if (!(card instanceof HTMLElement))
        throw new Error("Expected a settled request card");
      expect(marker.closest('[hidden], [aria-hidden="true"]')).toBeNull();
      expect(marker.parentElement?.textContent).toBe(
        "Mia Chen · Answered through Tracy",
      );
      const toggle = within(card).getByRole("button", {
        expanded: false,
        name: kind === "question" ? /Option A/ : /Denied by Mia Chen/,
      });
      fireEvent.click(toggle);
      expect(
        within(card).getByRole("button", { expanded: true }),
      ).toBeDefined();
      expect(within(card).getByText("Answered through Tracy")).toBe(marker);
    },
  );

  it.each(["question", "permission"] as const)(
    "keeps the usual outcome on a legacy %s card",
    async (kind) => {
      layout.phone = phone;
      await showSettledCard(kind, false);
      await screen.findByRole("button", {
        expanded: false,
        name: kind === "question" ? /Option A/ : /Denied by Mia Chen/,
      });
      expect(screen.queryByText("Answered through Tracy")).toBeNull();
    },
  );
});
