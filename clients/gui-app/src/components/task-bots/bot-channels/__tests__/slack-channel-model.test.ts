import { describe, expect, it } from "vitest";
import type { ConnectorBinding } from "@traycer/protocol/environment/connector-bindings";
import {
  emojiOfInput,
  handleOfInput,
  isValidEmojiInput,
  prefillHandle,
  sameTriggers,
  selectionOfTriggers,
  triggersOfSelection,
} from "@/components/task-bots/bot-channels/slack-channel-model";

type Trigger = ConnectorBinding["triggers"][number];

describe("prefillHandle", () => {
  it.each([
    ["Triage Bot", "triage-bot"],
    ["  --Triage__Bot!!  ", "triage-bot"],
    ["Ops  &  On-Call / Night", "ops-on-call-night"],
    ["Bot 2000", "bot-2000"],
  ])("turns %j into %j", (name, handle) => {
    expect(prefillHandle(name)).toBe(handle);
  });

  it.each(["", "   ", "!!!", "ボット", "---"])(
    "offers nothing for %j, so the person types one",
    (name) => {
      expect(prefillHandle(name)).toBe("");
    },
  );

  it("keeps the ASCII letters of a name that mixes scripts", () => {
    expect(prefillHandle("ボット alpha ボット")).toBe("alpha");
  });

  it("leaves no hyphen at the end after the cut", () => {
    expect(prefillHandle("a-very-long-bot-name-indeed")).toBe(
      "a-very-long-bot-name",
    );
  });

  it("cuts a long name to 21 characters", () => {
    expect(prefillHandle("abcdefghijklmnopqrstuvwxyz")).toBe(
      "abcdefghijklmnopqrstu",
    );
    expect(prefillHandle("abcdefghijklmnopqrstuvwxyz")).toHaveLength(21);
  });
});

describe("handleOfInput", () => {
  it("trims, drops one leading @ and lowercases", () => {
    expect(handleOfInput("  @triage-bot ")).toBe("triage-bot");
    expect(handleOfInput("triage-bot")).toBe("triage-bot");
    expect(handleOfInput("  @Triage-Bot ")).toBe("triage-bot");
  });
});

describe("emoji input", () => {
  it("drops the colons around a reaction's name", () => {
    expect(emojiOfInput(" :eyes: ")).toBe("eyes");
    expect(emojiOfInput("eyes")).toBe("eyes");
  });

  it("accepts one name and refuses empty, spaced or inner-colon text", () => {
    expect(isValidEmojiInput(":+1:")).toBe(true);
    expect(isValidEmojiInput("")).toBe(false);
    expect(isValidEmojiInput("::")).toBe(false);
    expect(isValidEmojiInput("two words")).toBe(false);
    expect(isValidEmojiInput("skin:tone")).toBe(false);
  });
});

describe("trigger lists", () => {
  it("compares triggers regardless of order or parameter key order", () => {
    expect(
      sameTriggers(
        [
          { kind: "reaction", parameters: { emoji: "eyes", extra: 1 } },
          { kind: "mention", parameters: {} },
        ],
        [
          { kind: "mention", parameters: {} },
          { kind: "reaction", parameters: { extra: 1, emoji: "eyes" } },
        ],
      ),
    ).toBe(true);
  });

  it("tells a different emoji, a missing trigger and an extra one apart", () => {
    const mention = { kind: "mention", parameters: {} };
    const base = [mention, { kind: "reaction", parameters: { emoji: "eyes" } }];
    expect(
      sameTriggers(base, [
        { kind: "mention", parameters: {} },
        { kind: "reaction", parameters: { emoji: "tada" } },
      ]),
    ).toBe(false);
    expect(sameTriggers(base, [mention])).toBe(false);
    expect(
      sameTriggers(base, [...base, { kind: "every_message", parameters: {} }]),
    ).toBe(false);
  });

  it("keeps a trigger of a kind this build does not know, and never shows it as a pick", () => {
    const future = { kind: "future_kind", parameters: { depth: 3 } };
    const stored: Trigger[] = [
      { kind: "thread_reply", parameters: {} },
      { kind: "mention", parameters: {} },
      future,
    ];

    const selection = selectionOfTriggers(stored);
    const written = triggersOfSelection(
      { ...selection, everyMessage: true },
      stored,
    );

    expect(selection).toEqual({
      mention: true,
      everyMessage: false,
      emoji: false,
      emojiName: "",
    });
    expect(written).toEqual([
      { kind: "thread_reply", parameters: {} },
      { kind: "mention", parameters: {} },
      { kind: "every_message", parameters: {} },
      future,
    ]);
  });

  it("keeps the stored triggers of a kind still wanted, with their parameters", () => {
    const stored: Trigger[] = [
      { kind: "thread_reply", parameters: { via: "import" } },
      { kind: "mention", parameters: { note: "x" } },
      { kind: "every_message", parameters: {} },
      { kind: "every_message", parameters: { only: "humans" } },
    ];

    expect(
      triggersOfSelection(
        { mention: true, everyMessage: true, emoji: false, emojiName: "" },
        stored,
      ),
    ).toEqual(stored);
  });

  it("drops every stored trigger of a kind turned off, and adds one for a kind turned on", () => {
    const stored: Trigger[] = [
      { kind: "thread_reply", parameters: {} },
      { kind: "every_message", parameters: {} },
      { kind: "every_message", parameters: { only: "humans" } },
      { kind: "reaction", parameters: { emoji: "eyes" } },
    ];

    expect(
      triggersOfSelection(
        { mention: true, everyMessage: false, emoji: false, emojiName: "eyes" },
        stored,
      ),
    ).toEqual([
      { kind: "thread_reply", parameters: {} },
      { kind: "mention", parameters: {} },
    ]);
  });

  it("always carries a thread reply, stored or added", () => {
    const off = {
      mention: false,
      everyMessage: true,
      emoji: false,
      emojiName: "",
    };

    expect(triggersOfSelection(off, [])).toEqual([
      { kind: "thread_reply", parameters: {} },
      { kind: "every_message", parameters: {} },
    ]);
    expect(
      triggersOfSelection(off, [
        { kind: "thread_reply", parameters: { via: "import" } },
      ]),
    ).toEqual([
      { kind: "thread_reply", parameters: { via: "import" } },
      { kind: "every_message", parameters: {} },
    ]);
  });

  it("names only the first stored reaction from the Emoji field, keeping its other parameters and the rest", () => {
    const stored: Trigger[] = [
      { kind: "reaction", parameters: { emoji: "eyes", skin: 2 } },
      { kind: "reaction", parameters: { emoji: "bug" } },
    ];

    expect(
      triggersOfSelection(
        {
          mention: false,
          everyMessage: false,
          emoji: true,
          emojiName: ":tada:",
        },
        stored,
      ),
    ).toEqual([
      { kind: "thread_reply", parameters: {} },
      { kind: "reaction", parameters: { emoji: "tada", skin: 2 } },
      { kind: "reaction", parameters: { emoji: "bug" } },
    ]);
  });

  it("writes one reaction when none is stored", () => {
    expect(
      triggersOfSelection(
        { mention: false, everyMessage: false, emoji: true, emojiName: "eyes" },
        [],
      ),
    ).toEqual([
      { kind: "thread_reply", parameters: {} },
      { kind: "reaction", parameters: { emoji: "eyes" } },
    ]);
  });

  it("reads back what it stored as the same triggers, so an untouched row writes nothing", () => {
    const stored: Trigger[] = [
      { kind: "reaction", parameters: { emoji: "bug" } },
      { kind: "thread_reply", parameters: { via: "import" } },
      { kind: "mention", parameters: { note: "x" } },
      { kind: "future_kind", parameters: { depth: 3 } },
    ];

    expect(
      sameTriggers(
        triggersOfSelection(selectionOfTriggers(stored), stored),
        stored,
      ),
    ).toBe(true);
  });

  it("differs from a binding stored without its thread reply, so the next write adds it", () => {
    const stored: Trigger[] = [{ kind: "mention", parameters: {} }];

    expect(
      sameTriggers(
        triggersOfSelection(selectionOfTriggers(stored), stored),
        stored,
      ),
    ).toBe(false);
  });

  it("reads a reaction whose emoji is not text as no name", () => {
    expect(
      selectionOfTriggers([{ kind: "reaction", parameters: { emoji: 7 } }]),
    ).toEqual({
      mention: false,
      everyMessage: false,
      emoji: true,
      emojiName: "",
    });
  });
});
