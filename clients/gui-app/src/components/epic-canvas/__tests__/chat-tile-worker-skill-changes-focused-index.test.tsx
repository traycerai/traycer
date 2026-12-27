import {
  shell,
  CHAT,
  FIRST,
  publish,
  startSilentTurn,
  lines,
} from "./chat-tile-worker-skill-changes-index-test-support";
import { act, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Message } from "@traycer/protocol/persistence/epic/messages";
import { workerChange } from "@/components/chat/__tests__/worker-skill-change-fixture";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { chatHarness, saveEdit } from "./chat-tile-queue-edit-harness";
import { submitCapture } from "./chat-tile-queue-edit-captures";
import { openTile, PLAIN } from "./chat-tile-old-history-harness";
import { personMessage, sends } from "./chat-tile-focused-jump-scene";

async function silentTurnRuns(at: number, ordinal: number): Promise<void> {
  const turn = startSilentTurn(
    at,
    ordinal,
    FIRST.messages.length + 2 * (ordinal - FIRST.messages.length),
  );
  act(() => {
    turn.list();
    turn.end();
    turn.hide();
  });
  await settleLegendList();
}

/** The stream drops, and its host makes a new index, which lists `messages`. */
async function reconnect(messages: readonly Message[]): Promise<void> {
  act(() => {
    const callbacks = chatHarness.callbacks();
    callbacks.onConnectionStatus("reconnecting", null, null, null);
    callbacks.onConnectionStatus("open", null, null, null);
  });
  await publish(messages, FIRST.epoch + 1);
}

/** The one line, under the bot's message its changes were made after. */
const UNDER_THE_REPLY = [
  { says: "Updated 2 skills", row: "assistant:turn-message-send" },
];

/** The chat with two silent turns after the bot's reply, in each of which a worker changed a skill. */
async function openAfterSilentTurns(): Promise<{
  /** The app learns what the workers changed. */
  readonly changesRead: () => Promise<void>;
}> {
  const answer = shell.hold("worker-changes");
  shell.workerChanges = [
    workerChange("notes", 210),
    workerChange("drafts", 310),
  ];
  await openTile({ version: 1, state: "new" }, PLAIN);
  await publish(FIRST.messages, FIRST.epoch);
  await silentTurnRuns(200, 2);
  await silentTurnRuns(300, 3);
  return {
    changesRead: async () => {
      answer();
      await waitFor(() => {
        expect(lines()).not.toEqual([]);
      });
      await settleLegendList();
    },
  };
}

describe("the skill changes of a bot's workers in turns the Focused index no longer names", () => {
  /** What the new index lists: the bot has sent the person more since. */
  const grown = [...FIRST.messages, ...sends(300, 1)];

  it("stand where they were made, and stay there as the person's message is sent and accepted", async () => {
    const { changesRead } = await openAfterSilentTurns();
    await reconnect(grown);
    expect(lines()).toEqual([]);

    await changesRead();
    expect(lines()).toEqual(UNDER_THE_REPLY);

    void saveEdit(submitCapture.onSubmitMessage);
    await settleLegendList();
    expect(lines()).toEqual(UNDER_THE_REPLY);

    const sent = chatHarness.sent.findLast((frame) => frame.kind === "send");
    if (sent === undefined) throw new Error("nothing was sent");
    const message = personMessage(sent.messageId, 500);
    act(() => {
      chatHarness
        .callbacks()
        .onMessageAccepted({ ...CHAT, kind: "messageAccepted", message });
    });
    await publish([...grown, message], FIRST.epoch + 1);
    expect(lines()).toEqual(UNDER_THE_REPLY);
  });

  it.each([
    { since: "the bot sent the person more", messages: grown },
    { since: "the bot sent nothing more", messages: FIRST.messages },
  ])(
    "stay one line in their place when a reconnect replaces the index, and $since",
    async ({ messages }) => {
      const { changesRead } = await openAfterSilentTurns();
      await changesRead();
      expect(lines()).toEqual(UNDER_THE_REPLY);

      await reconnect(messages);
      expect(lines()).toEqual(UNDER_THE_REPLY);
    },
  );
});
