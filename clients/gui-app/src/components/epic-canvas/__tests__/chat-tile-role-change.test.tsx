import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import {
  installAnimationDouble,
  type AnimationDoubles,
} from "@/components/chat/__tests__/animation-double";
import { assistantRecord } from "./chat-tile-courier-reactions-fixtures";
import { textBlock } from "./chat-tile-focused-jump-scene";
import {
  setLegendListScrollContainerScrollHeightOverride,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import {
  cleanUpQueueEditTileTest,
  hostState,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { openTile, PLAIN, publishChat } from "./chat-tile-old-history-harness";
import {
  applyWord,
  emitRoleChangeMessages,
  emitWholeTextWork,
  openAsWorker,
  saysHistory,
  WHOLE_TEXT_WORK,
  type RoleChangeWord,
} from "./chat-tile-role-change-harness";

const ORDERS: ReadonlyArray<
  readonly [RoleChangeWord, RoleChangeWord, RoleChangeWord]
> = [
  ["role", "list", "history"],
  ["role", "history", "list"],
  ["list", "role", "history"],
  ["list", "history", "role"],
  ["history", "role", "list"],
  ["history", "list", "role"],
];

let animations: AnimationDoubles | null = null;

beforeEach(() => {
  animations = installAnimationDouble();
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  setLegendListScrollContainerScrollHeightOverride(700);
});

afterEach(() => {
  animations?.restore();
  animations = null;
  cleanUpQueueEditTileTest();
});

function sendBox(): HTMLElement | null {
  return screen.queryByRole("button", { name: "Send" });
}

async function expectWholeText(): Promise<void> {
  expect(await screen.findByText(WHOLE_TEXT_WORK)).not.toBeNull();
}

describe("an open chat follows a role change", () => {
  it.each(ORDERS)(
    "worker to bot keeps the whole text through %s, %s, %s",
    async (...order) => {
      await openAsWorker();
      await settleLegendList();
      expect(sendBox()).toBeNull();
      await expectWholeText();
      expect(screen.queryByTestId("courier-detailed-view-toggle")).toBeNull();

      for (const [index, word] of order.entries()) {
        applyWord(word, index + 4);
        await settleLegendList();
        expect(screen.getByText(WHOLE_TEXT_WORK)).not.toBeNull();
        const eye = screen.queryByTestId("courier-detailed-view-toggle");
        if (index < 2) {
          expect(eye).toBeNull();
        } else {
          expect(eye?.getAttribute("aria-disabled")).toBe("true");
          expect(eye?.getAttribute("aria-label")).toBe(
            "Send a message to switch to Focused view",
          );
        }
      }
      expect(sendBox()).not.toBeNull();

      const foldedHistory = {
        version: 1,
        state: "folded",
        messageId: "message-first-bot",
        at: 5_000,
      } as const;
      saysHistory(foldedHistory, 10);
      publishChat(
        {
          chatKind: "bot",
          parentChatId: null,
          parentKind: "none",
          oldHistory: foldedHistory,
        },
        10,
      );
      emitRoleChangeMessages(
        [
          assistantRecord("message-role-change-work", 101, [
            textBlock("role-change-work", 101),
          ]),
          {
            role: "user",
            messageId: "message-first-bot",
            sender: { type: "user", userId: "owner-1" },
            message: {
              kind: "user",
              content: {
                type: "doc",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "First bot message" }],
                  },
                ],
              },
              browserAnnotations: [],
            },
            timestamp: 9_000,
            sessionAnchor: null,
          },
        ],
        {
          chatRole: { kind: "bot" },
          accessVerdict: { kind: "allowed" },
          history: { value: foldedHistory, revision: 10 },
        },
      );
      await settleLegendList();

      expect(screen.queryByText(WHOLE_TEXT_WORK)).toBeNull();
      const fold = await screen.findByTestId("old-history-fold");
      expect(fold.textContent).toContain("Earlier conversation");
      const enabledEye = screen.getByTestId("courier-detailed-view-toggle");
      expect(enabledEye.getAttribute("aria-disabled")).not.toBe("true");
      expect(enabledEye.getAttribute("aria-label")).toBe("Detailed view");
    },
  );

  it("hides bot work in a conversation until history says to show the whole text", async () => {
    await openTile({ version: 1, state: "new" }, PLAIN);
    emitWholeTextWork();
    await settleLegendList();
    expect(screen.queryByText(WHOLE_TEXT_WORK)).toBeNull();

    saysHistory({ version: 1, state: "unfolded" }, 4);

    await expectWholeText();
  });
});
