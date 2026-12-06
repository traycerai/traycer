import { describe, expect, it } from "vitest";
import {
  applyBotBoxDraftOperation,
  type BotBoxDraftOperation,
} from "../bot-box-draft-operations";
import type { PreferenceFieldRecord } from "../preference-field-edits";

const box = (text: string): string =>
  JSON.stringify({ text, content: null, seedId: 0, replyTo: null });

function recordWith(threadBoxes: PreferenceFieldRecord): PreferenceFieldRecord {
  return { version: 1, state: { accounts: { a: { threadBoxes } } } };
}

function apply(
  record: PreferenceFieldRecord | null,
  operation: BotBoxDraftOperation,
): PreferenceFieldRecord | null {
  return applyBotBoxDraftOperation(record, operation);
}

describe("bot box draft operations", () => {
  it("puts a box over whatever is stored and keeps the account's other boxes", () => {
    const stored = recordWith({
      bot: { one: box("other window"), two: box("kept") },
    });
    const next = apply(stored, {
      kind: "bot-box-write",
      account: "a",
      forgetBots: [],
      boxes: [
        {
          botId: "bot",
          key: "one",
          next: box("mine"),
          when: { kind: "always" },
        },
      ],
    });
    expect(next).toEqual(
      recordWith({ bot: { one: box("mine"), two: box("kept") } }),
    );
  });

  it("puts a retried box only while it is stored as the earlier write left it", () => {
    const written = box("written without its image");
    const operation: BotBoxDraftOperation = {
      kind: "bot-box-write",
      account: "a",
      forgetBots: [],
      boxes: [
        {
          botId: "bot",
          key: "one",
          next: box("with its image"),
          when: { kind: "stored", draft: written },
        },
      ],
    };
    expect(apply(recordWith({ bot: { one: written } }), operation)).toEqual(
      recordWith({ bot: { one: box("with its image") } }),
    );
    // Another window wrote the box since: it stays as that window wrote it.
    expect(
      apply(recordWith({ bot: { one: box("another window") } }), operation),
    ).toBeNull();
  });

  it("forgets every box of a bot, then puts the write's own boxes", () => {
    const next = apply(
      recordWith({ gone: { one: box("x") }, bot: { one: box("y") } }),
      {
        kind: "bot-box-write",
        account: "a",
        forgetBots: ["gone"],
        boxes: [
          { botId: "bot", key: "one", next: null, when: { kind: "always" } },
        ],
      },
    );
    expect(next).toEqual({ version: 1, state: { accounts: {} } });
  });

  it("puts a write's boxes after forgetting the same bot, so only they remain", () => {
    const next = apply(
      recordWith({ bot: { one: box("old one"), two: box("old two") } }),
      {
        kind: "bot-box-write",
        account: "a",
        forgetBots: ["bot"],
        boxes: [
          {
            botId: "bot",
            key: "one",
            next: box("new one"),
            when: { kind: "always" },
          },
        ],
      },
    );
    expect(next).toEqual(recordWith({ bot: { one: box("new one") } }));
  });

  it("sets a reply only on a stored box", () => {
    const replyTo = { messageId: "m", author: "ann", line: "hi" };
    const operation: BotBoxDraftOperation = {
      kind: "bot-box-reply",
      account: "a",
      botId: "bot",
      key: "one",
      replyTo,
    };
    expect(apply(recordWith({ bot: { one: box("x") } }), operation)).toEqual(
      recordWith({
        bot: {
          one: JSON.stringify({ text: "x", content: null, seedId: 0, replyTo }),
        },
      }),
    );
    expect(apply(recordWith({}), operation)).toBeNull();
  });

  it("changes nothing when applied again to its own result", () => {
    const written = box("first");
    const operation: BotBoxDraftOperation = {
      kind: "bot-box-write",
      account: "a",
      forgetBots: [],
      boxes: [
        {
          botId: "bot",
          key: "one",
          next: box("second"),
          when: { kind: "stored", draft: written },
        },
      ],
    };
    const once = apply(recordWith({ bot: { one: written } }), operation);
    expect(once).not.toBeNull();
    expect(apply(once, operation)).toBeNull();
  });
});
