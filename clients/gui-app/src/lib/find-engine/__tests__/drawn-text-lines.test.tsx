import "../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findTextMatches } from "@traycer/protocol/common/find-text";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  ChatAttachmentScopeContext,
  type ChatAttachmentScopeValue,
} from "@/components/chat/chat-attachment-scope-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { drawnComposerText } from "@/components/chat/composer/content-renderer/drawn-composer-text";
import { ComposerContentRenderer } from "@/components/chat/composer/content-renderer/composer-content-renderer";
import { AgentReferenceMarkdown } from "@/components/chat/segments/agent-reference-markdown";
import { drawnTextMatches } from "@/lib/find-engine/drawn-text-lines";
import { TraycerReferenceChip } from "@/markdown/components/traycer-reference-chip";
import { drawnMarkdownText } from "@/components/chat/__tests__/chat-find-rendering-fixture";

// The download chip asks the chat's computer only when tapped.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => ({
    getActiveHostId: () => "host-1",
    onChange: () => () => undefined,
  }),
}));

/** A query, and how many matches the message holds for it. */
type Probe = readonly [query: string, matches: number];

/**
 * Find pairs the nth match it counted with the nth match drawn, so the two
 * readings have to find the same matches.
 */
function expectAgreement(
  drawn: HTMLElement,
  counted: string,
  probes: ReadonlyArray<Probe>,
): void {
  const withoutSpace = (text: string) => text.replace(/\s+/g, "").toLowerCase();
  for (const [query, matches] of probes) {
    const ranges = drawnTextMatches(drawn, query, false);
    expect({
      query,
      counted: findTextMatches(counted, query, false).length,
      drawn: ranges.length,
    }).toEqual({ query, counted: matches, drawn: matches });
    // A `<br>` is in no text node, so a range over one reads without it.
    expect(ranges.map((range) => withoutSpace(range.toString()))).toEqual(
      ranges.map(() => withoutSpace(query)),
    );
  }
}

const paragraph = (...content: JsonContent[]): JsonContent => ({
  type: "paragraph",
  content,
});
const text = (value: string): JsonContent => ({ type: "text", text: value });

// jsdom has no browser stylesheet, which is where `pre` keeps its line breaks.
beforeEach(() => {
  const browserStyles = document.createElement("style");
  browserStyles.textContent = "pre, pre code { white-space: pre; }";
  document.head.append(browserStyles);
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  document.head.replaceChildren();
});

describe("a reply's counted text and its drawn elements", () => {
  it.each<{
    readonly name: string;
    readonly markdown: string;
    readonly probes: ReadonlyArray<Probe>;
  }>([
    {
      name: "bold, links, inline code and line breaks in a paragraph",
      markdown:
        "A part**ly** bold *whole* phrase with `code` and [a link](https://example.test) in\nit, then  \na break.",
      probes: [
        ["partly", 1],
        ["whole phrase with code and a link in it", 1],
        ["then a break", 1],
      ],
    },
    {
      name: "character references, an unfinished link and a script",
      markdown:
        "&lt; &amp; \\* done\n\n[label](https://example.test/partial\n\n<script>scripted()</script>\n\nshown",
      probes: [
        ["< & * done", 1],
        ["[label](", 1],
        ["scripted", 0],
        ["shown", 1],
      ],
    },
    {
      name: "list items and table cells",
      markdown: "- one\n- two\n\n| left | right |\n|---|---|\n| c d | e `f` |",
      probes: [
        ["one", 1],
        ["one two", 0],
        ["left right", 0],
        ["c d", 1],
        ["d e", 0],
        ["e f", 1],
      ],
    },
    {
      name: "a code block, whose language label is not part of it",
      markdown:
        "typed\n\n```typescript\nconst typescript = 1;\nconst next = 2;\n```",
      probes: [
        ["typescript", 1],
        ["next = 2", 1],
        ["1; const", 0],
      ],
    },
    {
      name: "a footnote definition on its own",
      markdown: "Claim[^a].\n\n[^a]: the source",
      probes: [
        ["claim", 1],
        ["the source", 0],
      ],
    },
    {
      name: "a chat reference",
      markdown:
        'Ask <traycer-chat epicId="e1" chatId="c1">old name</traycer-chat> today',
      probes: [["ask old name today", 1]],
    },
    {
      name: "a chat reference with no ids",
      markdown: "a <traycer-chat>written words</traycer-chat> b",
      probes: [["a written words b", 1]],
    },
    {
      name: "an empty chat reference, whose chip reads Agent",
      markdown: "a <traycer-chat></traycer-chat> b",
      probes: [["a Agent b", 1]],
    },
    {
      name: "a document reference drawn as a chip",
      markdown:
        'a <traycer-spec epicId="e1" specId="s1">spec words</traycer-spec> b',
      probes: [["a spec words b", 1]],
    },
    {
      name: "an image's description",
      markdown: "![diagram](https://example.test/a.png)",
      probes: [["diagram", 0]],
    },
  ])("agree on $name", ({ markdown, probes }) => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <AgentReferenceMarkdown
          isStreaming={false}
          markdown={markdown}
          proseSize="normal"
          quotable
          components={null}
        />
      </QueryClientProvider>,
    );

    expectAgreement(container, drawnMarkdownText(markdown), probes);
  });
});

describe("a sent message's counted text and its drawn elements", () => {
  it("agree on marks, breaks, chips, lists, quotes and code", () => {
    const content: JsonContent = {
      type: "doc",
      content: [
        paragraph(
          text("part"),
          { type: "text", text: "ly bold", marks: [{ type: "bold" }] },
          { type: "hardBreak" },
          text("next\nline in "),
          {
            type: "mention",
            attrs: {
              contextType: "file",
              id: "secret-folder/target.ts",
              path: "secret-folder/target.ts",
              label: "target.ts",
            },
          },
          text(" now"),
        ),
        {
          type: "bulletList",
          content: [
            { type: "listItem", content: [paragraph(text("apple"))] },
            { type: "listItem", content: [paragraph(text("pear"))] },
          ],
        },
        {
          type: "blockquote",
          content: [paragraph(text("quoted")), paragraph(text("twice"))],
        },
        paragraph(text("see "), {
          type: "imageAttachment",
          attrs: { id: "picture", fileName: "shot.png" },
        }),
        {
          type: "codeBlock",
          attrs: { language: "typescript" },
          content: [text("let a = 1;\nlet b = 2;")],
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

    expectAgreement(
      container,
      drawnComposerText(content, Number.POSITIVE_INFINITY),
      [
        ["partly bold next line in target.ts", 1],
        ["now", 1],
        ["secret-folder", 0],
        ["apple pear", 0],
        ["pear", 1],
        ["quoted twice", 0],
        ["let b = 2", 1],
        ["1; let", 0],
        ["typescript", 0],
        ["Image#1", 0],
      ],
    );
    // Across the chip's copy text, which is in the range and not on screen.
    expect(drawnTextMatches(container, "in target.ts now", false)).toHaveLength(
      1,
    );
    expect(container.querySelector("button")).not.toBeNull();
  });
});

describe("a sent message's attached files", () => {
  const hostId = "host-1";
  const file: JsonContent = {
    type: "fileAttachment",
    attrs: {
      id: "file-1",
      hash: "a".repeat(64),
      fileName: "report.pdf",
      mediaType: "application/pdf",
      size: 2048,
    },
  };

  it.each<{
    readonly name: string;
    readonly node: JsonContent;
    readonly scope: ChatAttachmentScopeValue | null;
  }>([
    { name: "a file with nothing to open it", node: file, scope: null },
    {
      name: "a file that downloads",
      node: file,
      scope: {
        epicId: "epic-1",
        chatId: "chat-1",
        hostId,
        servingHostId: hostId,
        computerOutOfReach: false,
        imageWaitsFor: null,
        hostVersion: null,
        client: null,
      },
    },
    {
      name: "a file that is unavailable",
      node: {
        type: "externalUnavailableAttachment",
        attrs: { fileName: "report.pdf" },
      },
      scope: null,
    },
  ])("agree on the name of $name", ({ node, scope }) => {
    recordNegotiatedHostManifest(hostId, {
      "epic.readChatFile": { major: 1, minor: 0 },
    });
    const content: JsonContent = {
      type: "doc",
      content: [paragraph(text("see "), node)],
    };
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider delayDuration={0}>
          <ChatAttachmentScopeContext value={scope}>
            <ComposerContentRenderer
              content={content}
              variant={undefined}
              className={undefined}
              testId={undefined}
            />
          </ChatAttachmentScopeContext>
        </TooltipProvider>
      </QueryClientProvider>,
    );

    expectAgreement(
      container,
      drawnComposerText(content, Number.POSITIVE_INFINITY),
      [
        ["see report.pdf", 1],
        ["KiB", 0],
        ["unavailable", 0],
      ],
    );
    expect(container.querySelector("button") === null).toBe(scope === null);
  });
});

describe("drawnTextMatches", () => {
  function matches(html: string, query: string): number {
    const root = document.createElement("div");
    root.innerHTML = html;
    document.body.append(root);
    const found = drawnTextMatches(root, query, false).length;
    root.remove();
    return found;
  }

  it("runs past a chip's icon that is a box of its own, as a bot's face is", () => {
    const { container } = render(
      <TooltipProvider>
        <p>
          Ask{" "}
          <TraycerReferenceChip
            icon={<span style={{ display: "flex" }} />}
            title={undefined}
            refKind="chat"
            onOpen={() => undefined}
            sameEpicNodeRef={null}
            epicId={undefined}
          >
            Release bot
          </TraycerReferenceChip>{" "}
          first
        </p>
      </TooltipProvider>,
    );
    expect(
      drawnTextMatches(container, "ask release bot first", false),
    ).toHaveLength(1);
  });

  it("ends the line at an element it leaves out", () => {
    expect(matches("ab<span data-find-skip>x</span>cd", "abcd")).toBe(0);
  });

  it.each([
    ["an icon", "<svg><text>x</text></svg>"],
    ["an aria-hidden element", "<span aria-hidden='true'>x</span>"],
  ])("runs the line on past %s", (_name, between) => {
    expect(matches(`ab${between}cd`, "abcd")).toBe(1);
  });

  it("does not match an element that is not displayed", () => {
    expect(matches("<span style='display:none'>gone</span>", "gone")).toBe(0);
  });

  it("ends a line at each line break of pre-wrapped text", () => {
    const html = "<div style='white-space: pre-wrap'>one\ntwo</div>";

    expect(matches(html, "one two")).toBe(0);
    expect(matches(html, "two")).toBe(1);
  });
});
