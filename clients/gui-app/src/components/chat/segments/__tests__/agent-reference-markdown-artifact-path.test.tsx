/**
 * A bare artifact path in agent-reference markdown through the REAL render
 * path (`AgentReferenceMarkdown` over `TraycerMarkdown`): guards the reported
 * regression where a path like
 * `.../epics/<id>/artifacts/.../screenshots/index.html` rendered as a UUID
 * task chip for the embedded epic id, surrounded by the rest of the path as
 * raw text, instead of one artifact chip for the whole path. The hast-level
 * reproduction of that bug lives in
 * `markdown/plugins/__tests__/rehype-traycer-artifact-references.test.ts`;
 * this exercises the same markdown through the full wired-up component.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
import type { MessageSegment } from "@/stores/composer/chat-store";
import { AgentReferenceMarkdown } from "@/components/chat/segments/agent-reference-markdown";
import { ChatRowStreamingContext } from "@/components/chat/chat-row-turn-context";
import {
  MarkdownLinkContext,
  type MarkdownLinkPolicy,
} from "@/markdown/links/markdown-link-context";

afterEach(cleanup);

const EPIC_ID = "4f14b1e2-9c3a-4b7d-8e21-7a2c5d6f9b10";
const ARTIFACT_PATH = `/Users/tgill/.traycer/epics/${EPIC_ID}/artifacts/md-objects-t2-degraded-strip/screenshots/index.html`;

function stubPolicy(
  openFileLink: MarkdownLinkPolicy["openFileLink"],
): MarkdownLinkPolicy {
  return { openFileLink, supersedePendingFileLink: () => undefined };
}

function renderWithPolicy(
  markdown: string,
  policy: MarkdownLinkPolicy,
  isStreaming: boolean,
) {
  return render(
    <ChatRowStreamingContext.Provider value={isStreaming}>
      <MarkdownLinkContext.Provider value={policy}>
        <AgentReferenceMarkdown
          isStreaming={isStreaming}
          markdown={markdown}
          proseSize="compact"
          quotable={false}
          components={null}
        />
      </MarkdownLinkContext.Provider>
    </ChatRowStreamingContext.Provider>,
  );
}

describe("a bare artifact path in agent-reference markdown", () => {
  it("renders exactly one chip labeled by the containing folder, and opens the untouched full path on click", () => {
    const openFileLink = vi
      .fn<MarkdownLinkPolicy["openFileLink"]>()
      .mockReturnValue(true);
    renderWithPolicy(`See ${ARTIFACT_PATH}.`, stubPolicy(openFileLink), false);

    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute("data-traycer-ref")).toBe("artifact");
    expect(buttons[0].textContent).toBe("screenshots");

    fireEvent.click(buttons[0]);

    expect(openFileLink).toHaveBeenCalledWith({
      path: ARTIFACT_PATH,
      line: null,
      col: null,
      isDirectory: false,
      mustExist: false,
    });
  });

  it("keeps unfinished artifact tails plain until bytes terminate the path", () => {
    const openFileLink = vi
      .fn<MarkdownLinkPolicy["openFileLink"]>()
      .mockReturnValue(true);
    const base = `/Users/tgill/.traycer/epics/${EPIC_ID}/artifacts/plan-`;
    const { rerender } = renderWithPolicy(
      `See ${base}`,
      stubPolicy(openFileLink),
      true,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(EPIC_ID)).toBeNull();
    expect(screen.getByText(`See ${base}`)).toBeTruthy();

    rerender(
      <ChatRowStreamingContext.Provider value>
        <MarkdownLinkContext.Provider value={stubPolicy(openFileLink)}>
          <AgentReferenceMarkdown
            isStreaming
            markdown={`See ${base}1234 `}
            proseSize="compact"
            quotable={false}
            components={null}
          />
        </MarkdownLinkContext.Provider>
      </ChatRowStreamingContext.Provider>,
    );
    const button = screen.getByRole("button", { name: "plan-1234" });
    fireEvent.click(button);
    expect(openFileLink).toHaveBeenCalledWith({
      path: `${base}1234`,
      line: null,
      col: null,
      isDirectory: false,
      mustExist: false,
    });
  });

  it("does not promote unfinished list, extension, or inline-code tails", () => {
    const openFileLink = vi
      .fn<MarkdownLinkPolicy["openFileLink"]>()
      .mockReturnValue(true);
    const paths = [
      `- ${ARTIFACT_PATH.slice(0, -"screenshots/index.html".length)}plan-`,
      `/Users/tgill/.traycer/epics/${EPIC_ID}/artifacts/notes/bar.`,
      `See \`/Users/tgill/.traycer/epics/${EPIC_ID}/artifacts/plan-`,
    ];
    for (const markdown of paths) {
      const view = renderWithPolicy(markdown, stubPolicy(openFileLink), true);
      expect(screen.queryByRole("button")).toBeNull();
      expect(screen.queryByText(EPIC_ID)).toBeNull();
      expect(view.container.textContent).toContain(EPIC_ID);
      view.unmount();
    }
  });

  it("promotes a terminated streaming tail and a final non-streaming tail", () => {
    const openFileLink = vi
      .fn<MarkdownLinkPolicy["openFileLink"]>()
      .mockReturnValue(true);
    const finished = `See ${ARTIFACT_PATH.replace("screenshots/index.html", "plan-1234")}`;
    const view = renderWithPolicy(finished, stubPolicy(openFileLink), false);
    expect(screen.getByRole("button", { name: "plan-1234" })).toBeTruthy();
    view.unmount();
    for (const ending of [
      " ",
      ",",
      ". Next",
      ")",
      "`",
      "\n- next",
      "\n\nNext paragraph",
    ]) {
      let markdown = `${finished}${ending}`;
      if (ending === ")") markdown = `(${finished.slice(4)})`;
      if (ending === "`") markdown = `\`${finished.slice(4)}\``;
      const streamed = renderWithPolicy(
        markdown,
        stubPolicy(openFileLink),
        true,
      );
      expect(screen.getAllByRole("button")).toHaveLength(1);
      streamed.unmount();
    }
  });

  it("keeps fenced code and markdown link behavior unchanged", () => {
    const openFileLink = vi
      .fn<MarkdownLinkPolicy["openFileLink"]>()
      .mockReturnValue(true);
    const fenced = renderWithPolicy(
      `\`\`\`\n${ARTIFACT_PATH}\n\`\`\``,
      stubPolicy(openFileLink),
      false,
    );
    expect(
      fenced.container.querySelector('[data-traycer-ref="artifact"]'),
    ).toBeNull();
    fenced.unmount();
    renderWithPolicy(
      `[the plan](${ARTIFACT_PATH})`,
      stubPolicy(openFileLink),
      false,
    );
    expect(screen.getByRole("button", { name: "the plan" })).toBeTruthy();
  });

  it("renders a trailing artifact from finished, stopped, failed, and restored rows", () => {
    const path = `/Users/tgill/.traycer/epics/${EPIC_ID}/artifacts/plan-1234`;
    const text: MessageSegment = {
      id: "text",
      kind: "text",
      markdown: `See ${path}`,
      isStreaming: true,
    };
    const cases: ReadonlyArray<ReadonlyArray<MessageSegment>> = [
      [text],
      [text],
      [
        text,
        {
          id: "error",
          kind: "error",
          message: "failed",
          recoverable: false,
          code: null,
          failure: null,
          hostTimestamp: null,
        },
      ],
    ];
    const queryClient = new QueryClient();
    for (const [index, segments] of cases.entries()) {
      const view = render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <MarkdownLinkContext.Provider
              value={stubPolicy(
                vi
                  .fn<MarkdownLinkPolicy["openFileLink"]>()
                  .mockReturnValue(true),
              )}
            >
              <AssistantMessageBody
                turnId={null}
                segments={segments}
                backgroundToolBlockIds={new Set<string>()}
                runState={null}
                messageId={`message-${index}`}
                elapsedStartedAt={0}
                turnHasOnlyAutonomousResumeSegments={false}
                autonomousResumeOwed={false}
                foldedBackgroundEvents={undefined}
                showCompletionFooter={false}
                pausedDurationMs={0}
                pausedSinceMs={null}
                completedAt={5_000}
                stopped={
                  index === 1
                    ? {
                        stoppedAt: 5_000,
                        reason: null,
                        turnHadOutput: true,
                        turnReplySegments: segments,
                      }
                    : null
                }
                meta={null}
                manualRungAnchorId={null}
                nextStepActions={null}
                forkAction={null}
                interviewDeliveryRetry={null}
                routingSettledNoticeId={null}
              />
            </MarkdownLinkContext.Provider>
          </TooltipProvider>
        </QueryClientProvider>,
      );
      expect(screen.getByRole("button", { name: "plan-1234" })).toBeTruthy();
      view.unmount();
    }
  });
});
