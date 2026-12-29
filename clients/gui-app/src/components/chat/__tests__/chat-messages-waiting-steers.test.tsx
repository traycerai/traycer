import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatIndexChange } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  openChatQueuedPromptItemSchema,
  type OpenChatQueuedPromptItem,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  CHAT_ID,
  EPIC_ID,
  doc,
  person,
  personEntry,
  turnEntry,
  runningChat,
  runningReply,
  steerBlock,
  rowTop,
} from "./chat-messages-bots-store-helpers";
import { queuedOutside } from "@/components/courier/__tests__/courier-outside-folds-support";

const queued = (messageId: string, createdAt: number) =>
  openChatQueuedPromptItemSchema.parse({
    ...person(messageId, createdAt),
    kind: "prompt",
    queueItemId: messageId,
    settings: {
      ultracode: false,
      harnessId: "claude",
      model: "claude-sonnet",
      permissionMode: "supervised",
      reasoningEffort: null,
      serviceTier: null,
      agentMode: "regular",
      profileId: null,
    },
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    delivery: "same_turn",
    status: "pending",
    targetTurnId: "t",
    steerRequest: null,
    fallbackReason: null,
    createdAt,
    updatedAt: createdAt,
  });

function waitingSteers(focused: boolean) {
  const bot = runningChat(focused);
  const { opened, refresh, index, publish } = bot;
  const head = runningReply();
  publish(2, 0, [head]);
  index(2, 1, [
    {
      type: "appended",
      entries: [{ ...turnEntry("t", 5, "d"), focusedClass: "drawn" }],
    },
  ]);
  const queue = (...items: OpenChatQueuedPromptItem[]) =>
    opened.callbacks().onQueueChanged({
      kind: "queueChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      queue: { status: "running", items },
    });
  async function check(...expected: string[]) {
    await refresh();
    const tops = expected.map(rowTop);
    for (let i = 1; i < tops.length; i++) {
      expect(tops[i - 1], expected.join(", ")).toBeLessThan(tops[i]);
    }
  }
  return { ...bot, queue, check, head };
}
describe("waiting steers", () => {
  const first = queued("Next 6", 12);
  const second = queued("Next 7", 13);
  const third = queued("Next 8", 14);
  it("keeps three quick sends in order across acceptance, split and index", async () => {
    const { accept, queue, check, head, publish, index, get } =
      waitingSteers(true);
    const names = [first.messageId, second.messageId, third.messageId];
    queue(first, second, third);
    await check(...names);
    const records: Message[] = [head];
    for (const [i, id] of names.entries()) {
      const at = 15 + i;
      const user = person(id, at);
      accept(user);
      await check(...names);
      queue(...[first, second, third].slice(i + 1));
      await check(...names);
      records.push(user, {
        ...head,
        messageId: "part-" + i,
        timestamp: at,
        startedAt: at,
        blocksVersion: 1,
        blocks: [steerBlock(id, at)],
      });
      publish(3 + i, 1 + i, [...records]);
      await check(...names);

      const entry = personEntry(id, at, { focusedClass: "drawn" });
      const changes: ChatIndexChange[] = [
        { type: "appended", entries: [entry] },
      ];
      if (i === 0)
        changes.push({
          type: "updated",
          entries: [
            {
              ordinal: 1,
              entry: {
                ...turnEntry("t:part:0", 10, "split"),
                focusedClass: "drawn",
              },
            },
          ],
        });
      index(3 + i, 2 + i, changes);
      expect(get().transcriptWindow.skeleton[2 + i]?.rowId).toBe(id);
      await check(...names);
    }
  });
  it("keeps another person's accepted row in order through an edit and withdrawal", async () => {
    const { accept, queue, check, opened } = waitingSteers(true);
    queue(first, second, third);
    accept(person(first.messageId, 15));
    accept({
      ...person("From Pat", 16),
      sender: { type: "user", userId: "pat" },
    });
    queue(second, third);
    await check("Next 6", "From Pat", "Next 7", "Next 8");
    const edited = {
      ...second,
      message: { ...second.message, content: doc("Updated") },
      updatedAt: 17,
    };
    queue(edited, third);
    await check("Next 6", "From Pat", "Updated", "Next 8");
    expect(screen.queryByText("Next 7")).toBeNull();
    opened.callbacks().onEventAppended({
      kind: "eventAppended",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      event: {
        eventId: "cancel",
        type: "queue.cancelled",
        timestamp: 18,
        clientActionId: null,
        actor: null,
        message: null,
        turnId: null,
        messageId: second.messageId,
        queueItemId: second.queueItemId,
        approvalId: null,
        blockId: null,
        severity: "info",
        metadata: {},
      },
    });
    queue(third);
    await check("Next 6", "From Pat", "Next 8");
    expect(screen.queryByText("Updated")).toBeNull();
  });
  it("keeps a waiting service delivery behind an earlier queued send", async () => {
    const { queue, accept, check } = waitingSteers(true);
    const outside = {
      ...queuedOutside("From Slack", "slack-delivery", "slack", 14),
      status: "pending" as const,
    };
    queue(first, second);
    await check("Next 6", "Next 7");
    queue(first, second, outside);
    await check("Next 6", "Next 7", "#release");
    accept(person("Next 6", 15));
    queue(second, outside);
    await check("Next 6", "Next 7", "#release");
  });

  it.each([true, false])(
    "leaves an unqueued local send in place (Focused %s)",
    async (focused) => {
      const { queueNext, accept, check } = waitingSteers(focused);
      queueNext();
      accept({
        ...person("From Pat", 21),
        sender: { type: "user", userId: "pat" },
      });
      await check("Next", "From Pat");
    },
  );

  it("leaves the waiting messages in the queue panel in Detailed", async () => {
    const { accept, queue, check } = waitingSteers(false);
    queue(first, second, third);
    accept(person(first.messageId, 15));
    await check("Next 6");
    expect(screen.queryByText("Next 7")).toBeNull();
    expect(screen.queryByText("Next 8")).toBeNull();
    accept(person(second.messageId, 16));
    await check("Next 6", "Next 7");
  });
});
