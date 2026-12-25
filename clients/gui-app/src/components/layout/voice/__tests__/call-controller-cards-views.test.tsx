import {
  cardActions,
  disconnect,
  openChat,
  publish,
  settle,
  setUpCall,
  tearDownCall,
  appendedTexts,
  sentTexts,
  say,
  world,
} from "./call-controller-harness";
import {
  MIGRATION,
  answer,
  bot,
  hear,
  picked,
  question,
  raise,
  raiseApproval,
  raiseInterview,
  routes,
  soon,
} from "./call-controller-cards-support";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { VoiceAnswerOutcome } from "@traycer-clients/shared/host-client/voice-sessions";

beforeEach(setUpCall);
afterEach(tearDownCall);

const ALLOW = { outcome: "decision", decision: "allow" } as const;
const ASKED = [{ question: "Where to?", options: ["Staging", "Production"] }];

interface Card {
  readonly card: string;
  readonly raised: () => Promise<void>;
  readonly words: string;
  readonly outcome: VoiceAnswerOutcome;
}

const INTERVIEW: Card = {
  card: "an interview",
  raised: () => raiseInterview(ASKED),
  words: "number one",
  outcome: picked(["1"], null, true),
};
const APPROVAL: Card = {
  card: "an approval",
  raised: () => raiseApproval(MIGRATION),
  words: "allow it",
  outcome: ALLOW,
};
const QUESTION: Card = {
  card: "a question",
  raised: () => raise([question("r1")]),
  words: "number one",
  outcome: picked(["1"], null, true),
};

/** Words the card takes; an approval's decision is read back and agreed to. */
async function answered({ words, outcome }: Card): Promise<void> {
  await answer(words, outcome);
  if (outcome.outcome !== "decision") return;
  await hear();
  await say("yes");
}

describe.each([
  { view: "full", focused: false },
  { view: "Focused", focused: true },
])("a card on a chat that opens on its $view list", ({ focused }) => {
  beforeEach(() => {
    bot().focused = focused;
  });

  it.each([QUESTION, APPROVAL, INTERVIEW])(
    "reads $card and takes its answer",
    async (card) => {
      await card.raised();
      await hear();

      await answered(card);

      expect(cardActions(bot())).toHaveLength(1);
    },
  );

  // A question's own reconnect is with the cases of words said while away.
  it.each([APPROVAL, INTERVIEW])(
    "takes words for $card said while the chat was away, once it is back",
    async (card) => {
      await card.raised();
      await hear();
      disconnect(bot());
      routes(card.outcome);

      await say(card.words);
      expect(world().answer).not.toHaveBeenCalled();
      openChat(bot());
      await settle();

      expect(world().answer).toHaveBeenCalledTimes(1);
      expect(sentTexts(bot())).toEqual([]);
    },
  );
});

/** The interview's block with what only the full view holds of it, or without. */
function showInterview(header: string | null, preview: string | null): void {
  const server = bot();
  server.messages = server.messages.map((message) =>
    message.role !== "assistant"
      ? message
      : {
          ...message,
          blocks: message.blocks.map((block) =>
            block.type !== "interview"
              ? block
              : {
                  ...block,
                  questions: block.questions.map((asked) => ({
                    ...asked,
                    header,
                    options: asked.options.map((option) => ({
                      ...option,
                      preview,
                    })),
                  })),
                },
          ),
        },
  );
  publish(server);
}

describe("an interview the chat then shows in its other view", () => {
  it("is not read again, and its answer is taken", async () => {
    await raiseInterview(ASKED);
    showInterview("Target", "a preview");
    await hear();
    const given = appendedTexts().length;

    showInterview(null, null);
    await soon();
    expect(appendedTexts()).toHaveLength(given);
    await answered(INTERVIEW);

    expect(cardActions(bot())).toHaveLength(1);
  });
});
