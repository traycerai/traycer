import { afterEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";
import {
  holdsOnlyCrossQuestion,
  seedCrossQuestionDraft,
  withdrawCrossQuestionDraft,
} from "@/lib/chats/cross-question-prefill";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";

const address: ChatDraftAddress = {
  epicId: "prefill-epic",
  chatId: "prefill-chat",
};
const quote = buildQuoteBlockquote({
  text: "Question: Keep this?",
  fenceLanguage: null,
});

function seededContent(): JsonContent {
  seedCrossQuestionDraft(address, quote);
  return readComposerDraftSnapshot(address).content;
}

afterEach(() => {
  withdrawCrossQuestionDraft(address);
  useComposerDraftStore.setState({ drafts: {} });
});

describe("cross question prefill", () => {
  it("recognizes the seeded quote and extra empty paragraphs", () => {
    const content = seededContent();
    expect(holdsOnlyCrossQuestion(address, content)).toBe(true);
    expect(
      holdsOnlyCrossQuestion(address, {
        ...content,
        content: [
          ...(content.content ?? []),
          { type: "paragraph" },
          { type: "paragraph" },
        ],
      }),
    ).toBe(true);
  });

  it("stops treating the draft as quote-only once text is typed under the quote", () => {
    const content = seededContent();
    expect(
      holdsOnlyCrossQuestion(address, {
        ...content,
        content: [
          ...(content.content ?? []),
          { type: "paragraph", content: [{ type: "text", text: "Why?" }] },
        ],
      }),
    ).toBe(false);
  });

  it.each([
    {
      type: "imageAttachment",
      attrs: {
        id: "image-1",
        fileName: "image.png",
        mimeType: "image/png",
        size: 1,
        b64content: "AA==",
        hash: "image-hash",
      },
    },
    {
      type: "fileAttachment",
      attrs: {
        id: "file-1",
        hash: "hash-1",
        fileName: "notes.txt",
        mediaType: "text/plain",
        size: 1,
      },
    },
  ] as const)(
    "does not call a draft with a $type attachment quote-only",
    (attachment) => {
      const content = seededContent();
      expect(
        holdsOnlyCrossQuestion(address, {
          ...content,
          content: [
            ...(content.content ?? []),
            { type: "paragraph", content: [attachment] },
          ],
        }),
      ).toBe(false);
    },
  );

  it("does not recognize an edited quote or a different address", () => {
    const content = seededContent();
    const edited: JsonContent = {
      ...content,
      content: [
        {
          type: "blockquote",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Changed question" }],
            },
          ],
        },
        { type: "paragraph" },
      ],
    };
    expect(holdsOnlyCrossQuestion(address, edited)).toBe(false);
    expect(
      holdsOnlyCrossQuestion(
        { epicId: "other-epic", chatId: address.chatId },
        content,
      ),
    ).toBe(false);
  });

  it("withdraws a draft that still holds only the quote", () => {
    seededContent();
    withdrawCrossQuestionDraft(address);
    expect(readComposerDraftSnapshot(address).content.content).toEqual([
      expect.objectContaining({ type: "paragraph" }),
    ]);
  });

  it("keeps a draft with typed text when withdrawing the quote", () => {
    const content = seededContent();
    const typed: JsonContent = {
      ...content,
      content: [
        ...(content.content ?? []),
        { type: "paragraph", content: [{ type: "text", text: "Keep me" }] },
      ],
    };
    useComposerDraftStore
      .getState()
      .replaceDraft(address, typed, { from: 3, to: 3 });
    withdrawCrossQuestionDraft(address);
    expect(
      useComposerDraftStore.getState().drafts["prefill-epic:prefill-chat"]
        ?.content,
    ).toEqual(typed);
  });
});
