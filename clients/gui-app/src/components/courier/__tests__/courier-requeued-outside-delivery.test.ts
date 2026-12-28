import { describe, expect, it } from "vitest";
import { splitWaitingPersonSends } from "@/components/chat/chat-queue-utils";
import {
  DAY_ONE,
  ENG,
  asListed,
  drawRun,
  outsideRow,
  priya,
  post,
  posted,
  turn,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import type { OpenChatQueuedPromptItem } from "@traycer/protocol/host/agent/gui/subscribe";

const SETTINGS = {
  ultracode: false,
  harnessId: "claude" as const,
  model: "claude-sonnet",
  permissionMode: "supervised" as const,
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular" as const,
  profileId: null,
};

function externalMessage(id: string, deliveryId: string, provider: string) {
  const source = outsideRow({
    ...priya(id, DAY_ONE),
    provider,
    ended: false,
    place: { ...ENG, name: "#release" },
  });
  if (source.message.kind !== "external")
    throw new Error("expected an external service message");
  return { ...source.message, deliveryId };
}

function queued(
  id: string,
  deliveryId: string,
  provider: string,
  at: number,
): OpenChatQueuedPromptItem {
  return {
    kind: "prompt",
    queueItemId: `queue-${id}`,
    messageId: id,
    message: externalMessage(id, deliveryId, provider),
    sender: { type: "user", userId: "owner-1" },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    delivery: "next_turn",
    status: "paused",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: at,
    updatedAt: at,
  };
}

function draw(persistedId: string, queuedId: string, deliveryId: string) {
  const persisted = outsideRow({
    ...priya(persistedId, DAY_ONE - 1),
    ended: false,
    place: { ...ENG, name: "#release" },
  });
  const waiting = splitWaitingPersonSends(
    {
      status: "paused",
      pausedReason: "stopped",
      items: [queued(queuedId, deliveryId, "slack", DAY_ONE)],
    },
    true,
  ).waiting;
  return drawRun(
    [{ ...persisted, message: externalMessage(queuedId, deliveryId, "slack") }],
    { events: [], activeTurn: null, waitingPersonSends: waiting },
    [],
    asListed,
  );
}

describe("a waiting service message", () => {
  it.each(["slack", "telegram", "msteams", "discord"])(
    "folds paused %s messages into their place as held",
    (service) => {
      const queue = {
        status: "paused" as const,
        pausedReason: "stopped",
        items: [
          queued("a", "delivery-a", service, DAY_ONE + 1),
          queued("b", "delivery-b", service, DAY_ONE + 2),
        ],
      };
      const split = splitWaitingPersonSends(queue, true);
      const drawn = drawRun(
        [],
        {
          events: [],
          activeTurn: null,
          waitingPersonSends: split.waiting,
        },
        [],
        asListed,
      );

      expect(drawn.rendered.map((row) => row.id)).toEqual(["a", "b"]);
      expect(drawn.rendered.map((row) => row.heldOutside)).toEqual([
        true,
        true,
      ]);
      expect([...drawn.lines.values()]).toMatchObject([
        {
          name: "#release",
          count: 2,
          held: 2,
          active: 0,
          answered: 0,
          counts: ["2 messages", "2 held"],
        },
      ]);
    },
  );

  it("deduplicates a persisted message by delivery id when requeue gave it a new message id", () => {
    const drawn = draw(
      "stored-message",
      "requeued-message",
      "slack-delivery-1",
    );

    expect(
      drawn.rendered.filter(
        (row) => row.externalMessage?.deliveryId === "slack-delivery-1",
      ),
    ).toHaveLength(1);
    expect([...drawn.lines.values()]).toMatchObject([
      { count: 1, held: 1, active: 0, answered: 0 },
    ]);
  });

  it("keeps one row when the persisted and queued message ids overlap", () => {
    const drawn = draw("same-message", "same-message", "slack-delivery-2");

    expect(
      drawn.rendered.filter((row) => row.id === "same-message"),
    ).toHaveLength(1);
    expect([...drawn.lines.values()]).toMatchObject([
      { count: 1, held: 1, active: 0, answered: 0 },
    ]);
  });
});

describe("an outside message as its held send resumes", () => {
  it("keeps one fold entry as held, in progress, then answered", () => {
    const item = queued("outside-held", "slack-message-a", "slack", DAY_ONE);
    const message = externalMessage(item.messageId, "slack-message-a", "slack");
    const arrival = { ...outsideRow(priya(item.messageId, DAY_ONE)), message };
    const held = drawRun(
      [],
      { events: [], activeTurn: null, waitingPersonSends: [item] },
      [],
      asListed,
    );
    const active = drawRun(
      [
        arrival,
        turn("replying", DAY_ONE + 1, [
          post("reply", DAY_ONE + 1, "outside-held", {
            status: "checking",
            cause: null,
            dismissed: false,
          }),
        ]),
      ],
      { events: [], activeTurn: null },
      [],
      asListed,
    );
    const answered = drawRun(
      [
        { ...arrival, message: { ...message, ended: true } },
        turn("replied", DAY_ONE + 2, [
          posted("reply", DAY_ONE + 2, "outside-held"),
        ]),
      ],
      { events: [], activeTurn: null },
      [],
      asListed,
    );

    const heldLine = [...held.lines.values()][0];
    const activeLine = [...active.lines.values()][0];
    const answeredLine = [...answered.lines.values()][0];
    expect(heldLine).toMatchObject({
      count: 1,
      held: 1,
      active: 0,
      answered: 0,
    });
    expect(activeLine).toMatchObject({ count: 1, active: 1, answered: 0 });
    expect(answeredLine).toMatchObject({ count: 1, active: 0, answered: 1 });
    expect(activeLine.held).toBeUndefined();
    expect(answeredLine.held).toBeUndefined();
    expect(activeLine.id).toBe(heldLine.id);
    expect(answeredLine.id).toBe(heldLine.id);
    expect(held.targets.get("outside-held")?.line).toBe(heldLine.id);
    expect(active.targets.get("outside-held")?.line).toBe(activeLine.id);
    expect(answered.targets.get("outside-held")?.line).toBe(answeredLine.id);
    for (const drawn of [held, active, answered]) {
      expect(
        drawn.rendered.filter((row) => row.id === "outside-held"),
      ).toHaveLength(1);
    }
  });
});
