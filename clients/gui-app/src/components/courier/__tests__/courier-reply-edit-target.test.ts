import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { buildComposerExtensions } from "@/components/chat/composer/editor/editor-config";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { COURIER_REPLY_TO_ATTR } from "@traycer/protocol/host/courier/reply-quote-target";
import {
  courierReplyQuoteNode,
  courierReplyQuoteOf,
  withCourierReplyTarget,
} from "@/components/courier/courier-reply-quote";

/**
 * A reply edited in the composer's own editor: the editor keeps no id on a
 * quote, and the edit sends the quote leading to the message it answers
 * again where the person left it as it was.
 */

const QUOTED = { kind: "message", messageId: "message-3" } as const;

function replyWith(author: string, text: string): JsonContent {
  return {
    type: "doc",
    content: [
      courierReplyQuoteNode({ author, text, quoted: QUOTED }),
      { type: "paragraph", content: [{ type: "text", text: "Agreed" }] },
    ],
  };
}

const editors: Editor[] = [];

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

/** The content as the composer's editor holds it after loading it. */
function throughComposer(content: JsonContent): JsonContent {
  const element = document.createElement("div");
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    extensions: buildComposerExtensions({
      pickerStore: createComposerPickerStore(),
      getPlaceholder: () => "test",
      onSubmit: { current: () => undefined },
      slashProviderId: "claude",
      getHasPastedImageBytes: () => null,
      getIngestPastedComposerImages: () => null,
    }),
    content: { type: "doc", content: [{ type: "paragraph" }] },
  });
  editors.push(editor);
  editor.commands.setContent(content);
  return editor.getJSON();
}

/** The reply as the editor holds it once a mention is put at the end of the quote's last line. */
function throughComposerWithMention(content: JsonContent): JsonContent {
  const [quote, ...rest] = throughComposer(content).content ?? [];
  const lines = quote.content ?? [];
  const last = lines[lines.length - 1];
  const mention: JsonContent = {
    type: "mention",
    attrs: { id: "src/foo.ts", label: "foo.ts" },
  };
  return throughComposer({
    type: "doc",
    content: [
      {
        ...quote,
        content: [
          ...lines.slice(0, -1),
          { ...last, content: [...(last.content ?? []), mention] },
        ],
      },
      ...rest,
    ],
  });
}

describe("a reply's quote through the composer's editor", () => {
  const original = replyWith("Dana Okafor", "Ship it");

  it("loses the id of the message it answers, which the edit's send gives back", () => {
    const edited = throughComposer(original);

    expect(edited.content?.[0].attrs?.[COURIER_REPLY_TO_ATTR]).toBeUndefined();
    const restored = withCourierReplyTarget(original, edited);
    expect(courierReplyQuoteOf(restored, null)?.quoted).toEqual(QUOTED);
    expect(restored.content?.slice(1)).toEqual(edited.content?.slice(1));
  });

  it("does not give it back to a quote the edit changed", () => {
    const edited = throughComposer(replyWith("Dana Okafor", "Ship it now"));

    expect(withCourierReplyTarget(original, edited)).toEqual(edited);
  });

  it("does not give it back to a message that led with no reply's quote", () => {
    const plain: JsonContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Hello" }] },
      ],
    };

    expect(withCourierReplyTarget(plain, plain)).toEqual(plain);
  });

  it("does not give it back to a quote whose line gained a mention, and keeps the mention", () => {
    const withMention = throughComposerWithMention(original);
    expect(JSON.stringify(withMention)).toContain('"mention"');

    const sent = withCourierReplyTarget(original, withMention);

    expect(sent).toEqual(withMention);
    expect(sent.content?.[0].attrs?.[COURIER_REPLY_TO_ATTR]).toBeUndefined();
    expect(JSON.stringify(sent)).toContain('"mention"');
  });
});
