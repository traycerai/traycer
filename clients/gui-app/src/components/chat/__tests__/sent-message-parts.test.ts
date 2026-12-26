import { describe, expect, it } from "vitest";
import { mentionAttachmentFromAttrs } from "@traycer/protocol/common/composer-mention-attrs";
import { sentMessageParts } from "@/components/chat/sent-message-parts";
import type { MentionAttachment } from "@/lib/composer/types";

function fileMention(path: string): MentionAttachment {
  const mention = mentionAttachmentFromAttrs({ contextType: "file", path });
  if (mention === null) throw new Error("not a mention");
  return mention;
}

describe("sentMessageParts", () => {
  const app = fileMention("src/app.tsx");

  it("leaves a sentence's punctuation after a mention as text", () => {
    expect(sentMessageParts("see @src/app.tsx, then go", [app])).toEqual([
      { start: 0, kind: "text", text: "see " },
      { start: 4, kind: "mention", mention: app, attached: true },
      { start: 16, kind: "text", text: "," },
      { start: 17, kind: "text", text: " then go" },
    ]);
  });

  it("reads a token no attachment names as a mention of its own path", () => {
    expect(sentMessageParts("see @src/other.ts now", [app])[1]).toMatchObject({
      kind: "mention",
      mention: { path: "src/other.ts" },
      attached: false,
    });
  });

  it("reads an attached token that ends the text as its mention", () => {
    expect(sentMessageParts("see @src/app.tsx", [app])).toEqual([
      { start: 0, kind: "text", text: "see " },
      { start: 4, kind: "mention", mention: app, attached: true },
    ]);
  });
});
