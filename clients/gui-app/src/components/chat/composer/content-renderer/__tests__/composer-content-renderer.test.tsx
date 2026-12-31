import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";
import { buildSubmittedChatJSONContent } from "@/lib/composer/tiptap-json-content";
import { ComposerContentRenderer } from "../composer-content-renderer";
import {
  droppedPathDocument,
  DROPPED_PATH_RECORD,
} from "../../__tests__/dropped-path-test-support";

afterEach(() => {
  cleanup();
});

function quoteDraft(): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "blockquote",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "the original point" }],
          },
        ],
      },
      {
        type: "paragraph",
        content: [{ type: "text", text: "my reply" }],
      },
    ],
  };
}

describe("blockquote submit round-trip", () => {
  it("passes a draft containing a blockquote through buildSubmittedChatJSONContent unchanged", () => {
    const draft = quoteDraft();
    expect(buildSubmittedChatJSONContent(draft, null)).toEqual(draft);
  });

  it("renders the submitted content through ComposerContentRenderer as a quote", () => {
    const submitted = buildSubmittedChatJSONContent(quoteDraft(), null);
    const { container } = render(
      <ComposerContentRenderer
        content={submitted}
        variant={undefined}
        className={undefined}
        testId={undefined}
      />,
    );

    const blockquote = container.querySelector("blockquote");
    expect(blockquote).not.toBeNull();
    if (blockquote === null) throw new Error("expected a rendered blockquote");
    expect(blockquote.textContent).toBe("the original point");
    expect(container.textContent).toContain("my reply");
  });
});

describe("quotes that follow each other", () => {
  it("stay apart where the writer answers each", () => {
    render(
      <ComposerContentRenderer
        content={{
          type: "doc",
          content: [
            quoteOf("First point"),
            { type: "paragraph", content: [{ type: "text", text: "Agreed" }] },
            quoteOf("Second point"),
          ],
        }}
        variant="message"
        className={undefined}
        testId={undefined}
      />,
    );

    expect(screen.getByText("First point")).toBeDefined();
    expect(screen.getByText("Second point")).toBeDefined();
    expect(screen.queryByRole("button", { name: /quotes/ })).toBeNull();
  });
});

function quoteOf(text: string): JsonContent {
  return buildQuoteBlockquote({ text, fenceLanguage: null });
}

describe("code marks with dropped-path facts", () => {
  it("renders the same inline code markup with and without the facts", () => {
    const withFacts = droppedPathDocument(
      DROPPED_PATH_RECORD,
      "data/orders.csv",
    );
    const withoutFacts: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "data/orders.csv",
              marks: [{ type: "code" }],
            },
          ],
        },
      ],
    };
    const renderContent = (value: JsonContent): string => {
      const { container, unmount } = render(
        <ComposerContentRenderer
          content={value}
          variant={undefined}
          className={undefined}
          testId={undefined}
        />,
      );
      const markup = container.innerHTML;
      unmount();
      return markup;
    };

    expect(renderContent(withFacts)).toBe(renderContent(withoutFacts));
    expect(renderContent(withFacts)).toContain(
      '<code class="rounded bg-muted/80 px-1 py-0.5 font-mono text-[0.85em]">data/orders.csv</code>',
    );
  });
});

describe("a node whose type is named like an inherited member", () => {
  it("renders its children the way an unknown node type does", () => {
    const content: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "constructor",
              content: [{ type: "text", text: "inner words" }],
            },
          ],
        },
      ],
    };
    const { container } = render(
      <ComposerContentRenderer
        content={content}
        variant={undefined}
        className={undefined}
        testId={undefined}
      />,
    );

    expect(container.textContent).toBe("inner words");
  });
});
