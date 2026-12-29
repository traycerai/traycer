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
import { Profiler } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
import type { MessageSegment } from "@/stores/composer/chat-store";
import { AgentReferenceMarkdown } from "@/components/chat/segments/agent-reference-markdown";
import { SubagentConversation } from "@/components/chat/segments/subagent-conversation";
import { ArtifactPathReference } from "@/markdown/components/artifact-path-reference";
import { TRAYCER_ARTIFACT_PATH_TAG } from "@/markdown/plugins/const";
import {
  MarkdownLinkContext,
  type MarkdownLinkPolicy,
} from "@/markdown/links/markdown-link-context";

afterEach(cleanup);

const EPIC_ID = "4f14b1e2-9c3a-4b7d-8e21-7a2c5d6f9b10";
const ARTIFACT_PATH = `/Users/tgill/.traycer/epics/${EPIC_ID}/artifacts/md-objects-t2-degraded-strip/screenshots/index.html`;
const PLAN_PREFIX = `/Users/tgill/.traycer/epics/${EPIC_ID}/artifacts/plan-`;

function artifactButtons(container: HTMLElement): HTMLButtonElement[] {
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>(
      '[data-traycer-ref="artifact"]',
    ),
  );
}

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
    <MarkdownLinkContext.Provider value={policy}>
      <AgentReferenceMarkdown
        isStreaming={isStreaming}
        markdown={markdown}
        proseSize="compact"
        quotable={false}
        components={null}
      />
    </MarkdownLinkContext.Provider>,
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
    const { container, rerender } = renderWithPolicy(
      `See ${base}`,
      stubPolicy(openFileLink),
      true,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(EPIC_ID)).toBeNull();
    expect(container.textContent).toContain(`See ${base}`);

    rerender(
      <MarkdownLinkContext.Provider value={stubPolicy(openFileLink)}>
        <AgentReferenceMarkdown
          isStreaming
          markdown={`See ${base}1234 `}
          proseSize="compact"
          quotable={false}
          components={null}
        />
      </MarkdownLinkContext.Provider>,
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

  it("keeps transformed open tails plain and opens their complete paths", () => {
    const prefix = `/Users/tgill/.traycer/epics/${EPIC_ID}/artifacts/plan-`;
    const cases = [
      {
        open: `|A|B|\n|--|--|\n|text|${prefix}`,
        closed: `|A|B|\n|--|--|\n|text|${prefix}1234|`,
        path: `${prefix}1234`,
      },
      {
        open: `See \`\`${prefix}`,
        closed: `See \`\`${prefix}1234\`\``,
        path: `${prefix}1234`,
      },
      {
        open: `See \`${prefix}`,
        closed: `See \`${prefix}1234\``,
        path: `${prefix}1234`,
      },
      {
        open: "Use \\` for code and read " + prefix,
        closed: "Use \\` for code and read " + prefix + "1234 ",
        path: `${prefix}1234`,
      },
      {
        open: `See ${prefix}chapter\\_1`,
        closed: `See ${prefix}chapter\\_1 `,
        path: `${prefix}chapter_1`,
      },
      {
        open: `See ${prefix}A&amp;B`,
        closed: `See ${prefix}A&amp;B `,
        path: `${prefix}A&B`,
      },
      { open: `See ${prefix}~`, closed: `See ${prefix}~ `, path: `${prefix}~` },
    ];
    for (const sample of cases) {
      const openFileLink = vi
        .fn<MarkdownLinkPolicy["openFileLink"]>()
        .mockReturnValue(true);
      const view = renderWithPolicy(
        sample.open,
        stubPolicy(openFileLink),
        true,
      );
      expect(
        view.container.querySelectorAll('[data-traycer-ref="artifact"]'),
      ).toHaveLength(0);
      view.rerender(
        <MarkdownLinkContext.Provider value={stubPolicy(openFileLink)}>
          <AgentReferenceMarkdown
            isStreaming
            markdown={sample.closed}
            proseSize="compact"
            quotable={false}
            components={null}
          />
        </MarkdownLinkContext.Provider>,
      );
      const button = view.container.querySelector<HTMLButtonElement>(
        '[data-traycer-ref="artifact"]',
      );
      expect(button?.textContent).toBe(sample.path.split("/").at(-1));
      if (button !== null) fireEvent.click(button);
      expect(openFileLink).toHaveBeenCalledWith({
        path: sample.path,
        line: null,
        col: null,
        isDirectory: false,
        mustExist: false,
      });
      view.unmount();
    }
  });

  it("suppresses only repeated open tail occurrences across paragraphs", () => {
    const p1 = `/Users/tgill/.traycer/epics/${EPIC_ID}/artifacts/plan-1234`;
    const p2 = `${p1}234`;
    const scenarios = [
      {
        first: `First ${p1}`,
        streaming: `First ${p1}\n\nSecond ${p1}`,
        finished: `First ${p1}\n\nSecond ${p2}`,
      },
      {
        first: `First \`${p1}\``,
        streaming: `First \`${p1}\`\n\nSecond \`${p1}`,
        finished: `First \`${p1}\`\n\nSecond \`${p2}\``,
      },
      { first: p1, streaming: `${p1}\n\n${p1}`, finished: `${p1}\n\n${p2}` },
    ];
    for (const scenario of scenarios) {
      const openFileLink = vi
        .fn<MarkdownLinkPolicy["openFileLink"]>()
        .mockReturnValue(true);
      const policy = stubPolicy(openFileLink);
      const view = renderWithPolicy(scenario.first, policy, true);
      view.rerender(
        <MarkdownLinkContext.Provider value={policy}>
          <AgentReferenceMarkdown
            isStreaming
            markdown={scenario.streaming}
            proseSize="compact"
            quotable={false}
            components={null}
          />
        </MarkdownLinkContext.Provider>,
      );
      let buttons = view.container.querySelectorAll<HTMLButtonElement>(
        '[data-traycer-ref="artifact"]',
      );
      expect(buttons, scenario.first).toHaveLength(1);
      fireEvent.click(buttons[0]);
      expect(openFileLink).toHaveBeenLastCalledWith({
        path: p1,
        line: null,
        col: null,
        isDirectory: false,
        mustExist: false,
      });
      view.rerender(
        <MarkdownLinkContext.Provider value={policy}>
          <AgentReferenceMarkdown
            isStreaming={false}
            markdown={scenario.finished}
            proseSize="compact"
            quotable={false}
            components={null}
          />
        </MarkdownLinkContext.Provider>,
      );
      buttons = view.container.querySelectorAll<HTMLButtonElement>(
        '[data-traycer-ref="artifact"]',
      );
      expect(buttons).toHaveLength(2);
      fireEvent.click(buttons[0]);
      fireEvent.click(buttons[1]);
      expect(
        openFileLink.mock.calls.slice(-2).map(([request]) => request.path),
      ).toEqual([p1, p2]);
      view.unmount();
    }
  });

  it("keeps markdown-transformed table tails plain until the cell closes", () => {
    const cases = [
      {
        open: `|A|B|\n|--|--|\n|${PLAN_PREFIX}`,
        closed: `|A|B|\n|--|--|\n|${PLAN_PREFIX}1234|`,
        path: `${PLAN_PREFIX}1234`,
      },
      {
        open: `|A|B|\n|--|--|\n|${PLAN_PREFIX}`,
        closed: `|A|B|\n|--|--|\n|${PLAN_PREFIX}1234|next|`,
        path: `${PLAN_PREFIX}1234`,
      },
      {
        open: `|A|B|C|\n|--|--|--|\n|a|${PLAN_PREFIX}`,
        closed: `|A|B|C|\n|--|--|--|\n|a|${PLAN_PREFIX}1234|next|`,
        path: `${PLAN_PREFIX}1234`,
      },
      {
        open: `| File | Description |\n| --- | --- |\n| ${PLAN_PREFIX}`,
        closed: `| File | Description |\n| --- | --- |\n| ${PLAN_PREFIX}1234 | next |`,
        path: `${PLAN_PREFIX}1234`,
      },
      {
        open: `A|B\n--|--\n${PLAN_PREFIX}`,
        closed: `A|B\n--|--\n${PLAN_PREFIX}1234|next`,
        path: `${PLAN_PREFIX}1234`,
      },
      {
        open: `A|B\n--|--\nfoo|${PLAN_PREFIX}`,
        closed: `A|B\n--|--\nfoo|${PLAN_PREFIX}1234|`,
        path: `${PLAN_PREFIX}1234`,
      },
    ];
    for (const sample of cases) {
      const openFileLink = vi
        .fn<MarkdownLinkPolicy["openFileLink"]>()
        .mockReturnValue(true);
      const policy = stubPolicy(openFileLink);
      const view = renderWithPolicy(sample.open, policy, true);
      expect(artifactButtons(view.container)).toHaveLength(0);
      view.rerender(
        <MarkdownLinkContext.Provider value={policy}>
          <AgentReferenceMarkdown
            isStreaming
            markdown={sample.closed}
            proseSize="compact"
            quotable={false}
            components={null}
          />
        </MarkdownLinkContext.Provider>,
      );
      const button = artifactButtons(view.container)[0];
      expect(button).toBeTruthy();
      fireEvent.click(button);
      expect(openFileLink).toHaveBeenCalledWith({
        path: sample.path,
        line: null,
        col: null,
        isDirectory: false,
        mustExist: false,
      });
      view.unmount();
    }
  });

  it("handles transformed entity, emphasis, empty list and quote tails, and div transitions", () => {
    const entityPath = PLAN_PREFIX.replace("artifacts", "artifac&#116;s");
    const cases = [
      {
        markdown: `See ${entityPath}`,
        expected: `${PLAN_PREFIX}1234`,
        settled: `See ${entityPath}1234 `,
      },
      {
        markdown: `**${PLAN_PREFIX}`,
        expected: `${PLAN_PREFIX}1234`,
        settled: `**${PLAN_PREFIX}1234**`,
      },
      {
        markdown: `- ${PLAN_PREFIX}1234\n- `,
        expected: `${PLAN_PREFIX}1234`,
        settled: null,
      },
      {
        markdown: `> ${PLAN_PREFIX}1234\n> `,
        expected: `${PLAN_PREFIX}1234`,
        settled: null,
      },
      {
        markdown: `${PLAN_PREFIX}1234\n<div>${PLAN_PREFIX}`,
        expected: `${PLAN_PREFIX}1234`,
        settled: null,
      },
    ];
    for (const sample of cases) {
      const openFileLink = vi
        .fn<MarkdownLinkPolicy["openFileLink"]>()
        .mockReturnValue(true);
      const view = renderWithPolicy(
        sample.markdown,
        stubPolicy(openFileLink),
        true,
      );
      if (sample.settled !== null) {
        expect(artifactButtons(view.container)).toHaveLength(0);
        view.rerender(
          <MarkdownLinkContext.Provider value={stubPolicy(openFileLink)}>
            <AgentReferenceMarkdown
              isStreaming
              markdown={sample.settled}
              proseSize="compact"
              quotable={false}
              components={null}
            />
          </MarkdownLinkContext.Provider>,
        );
      }
      const buttons = artifactButtons(view.container);
      expect(buttons).toHaveLength(1);
      fireEvent.click(buttons[0]);
      expect(openFileLink).toHaveBeenLastCalledWith({
        path: sample.expected,
        line: null,
        col: null,
        isDirectory: false,
        mustExist: false,
      });
      view.unmount();
    }
  });

  it("keeps unstable heading path counts stable as the final heading grows", () => {
    const first = `## ${PLAN_PREFIX}1234\n## ${PLAN_PREFIX}123`;
    const policy = stubPolicy(vi.fn<MarkdownLinkPolicy["openFileLink"]>());
    const view = renderWithPolicy(first, policy, true);
    const counts = [artifactButtons(view.container).length];
    view.rerender(
      <MarkdownLinkContext.Provider value={policy}>
        <AgentReferenceMarkdown
          isStreaming
          markdown={`${first}4`}
          proseSize="compact"
          quotable={false}
          components={null}
        />
      </MarkdownLinkContext.Provider>,
    );
    counts.push(artifactButtons(view.container).length);
    view.rerender(
      <MarkdownLinkContext.Provider value={policy}>
        <AgentReferenceMarkdown
          isStreaming
          markdown={`${first}45`}
          proseSize="compact"
          quotable={false}
          components={null}
        />
      </MarkdownLinkContext.Provider>,
    );
    counts.push(artifactButtons(view.container).length);
    view.rerender(
      <MarkdownLinkContext.Provider value={policy}>
        <AgentReferenceMarkdown
          isStreaming={false}
          markdown={`${first}45`}
          proseSize="compact"
          quotable={false}
          components={null}
        />
      </MarkdownLinkContext.Provider>,
    );
    counts.push(artifactButtons(view.container).length);
    expect(counts).toEqual([1, 1, 1, 2]);
  });

  it.each(["", "First "])(
    "preserves focus and chip identity for settled paragraph %s",
    (prefix) => {
      const settled = `${prefix}${PLAN_PREFIX}1234`;
      const policy = stubPolicy(vi.fn<MarkdownLinkPolicy["openFileLink"]>());
      const view = renderWithPolicy(
        `${settled}\n\n${prefix}${PLAN_PREFIX}123`,
        policy,
        true,
      );
      const chip = artifactButtons(view.container)[0];
      chip.focus();
      expect(document.activeElement).toBe(chip);
      view.rerender(
        <MarkdownLinkContext.Provider value={policy}>
          <AgentReferenceMarkdown
            isStreaming
            markdown={`${settled}\n\n${prefix}${PLAN_PREFIX}1234`}
            proseSize="compact"
            quotable={false}
            components={null}
          />
        </MarkdownLinkContext.Provider>,
      );
      expect(document.activeElement).toBe(chip);
      expect(artifactButtons(view.container)[0]).toBe(chip);
    },
  );

  it("does not update a profiled settled artifact chip as streaming tail bytes arrive", () => {
    const renders: string[] = [];
    const components = {
      [TRAYCER_ARTIFACT_PATH_TAG]: (props: Record<string, unknown>) => (
        <Profiler
          id={String(props["data-artifact-path"])}
          onRender={(id) => renders.push(id)}
        >
          <ArtifactPathReference {...props} />
        </Profiler>
      ),
    };
    const settled = `First ${PLAN_PREFIX}1234\n\nDone.\n\n`;
    const policy = stubPolicy(vi.fn<MarkdownLinkPolicy["openFileLink"]>());
    const tree = (markdown: string) => (
      <MarkdownLinkContext.Provider value={policy}>
        <AgentReferenceMarkdown
          isStreaming
          markdown={markdown}
          proseSize="compact"
          quotable={false}
          components={components}
        />
      </MarkdownLinkContext.Provider>
    );
    const view = render(tree(`${settled}Second `));
    renders.length = 0;
    for (const tail of [
      PLAN_PREFIX,
      `${PLAN_PREFIX}a`,
      `${PLAN_PREFIX}ab`,
      `${PLAN_PREFIX}abc`,
      `${PLAN_PREFIX}abcd`,
      "a.",
    ]) {
      view.rerender(tree(`${settled}Second ${tail}`));
    }
    expect(renders.filter((id) => id === `${PLAN_PREFIX}1234`)).toHaveLength(0);
  });

  it("promotes a subagent artifact tail when the child finishes", () => {
    const openFileLink = vi
      .fn<MarkdownLinkPolicy["openFileLink"]>()
      .mockReturnValue(true);
    const entry = {
      id: "text",
      kind: "text" as const,
      markdown: `Read ${PLAN_PREFIX}1234`,
      isStreaming: true,
    };
    const tree = (isStreaming: boolean) => (
      <MarkdownLinkContext.Provider value={stubPolicy(openFileLink)}>
        <SubagentConversation isStreaming={isStreaming} entries={[entry]} />
      </MarkdownLinkContext.Provider>
    );
    const view = render(tree(true));
    expect(artifactButtons(view.container)).toHaveLength(0);
    view.rerender(tree(false));
    const button = artifactButtons(view.container)[0];
    expect(button).toBeTruthy();
    fireEvent.click(button);
    expect(openFileLink).toHaveBeenCalledWith({
      path: `${PLAN_PREFIX}1234`,
      line: null,
      col: null,
      isDirectory: false,
      mustExist: false,
    });
  });

  it.each([
    ["nested open inline code", `- first\n  - \`${PLAN_PREFIX}`, true, null],
    ["nested ordinary text", "- first\n  - second", true, null],
    ["nested settled ordinary text", "- first\n  - second", false, null],
    ["nested open bare artifact", `- first\n  - ${PLAN_PREFIX}`, true, null],
    [
      "nested closed inline artifact",
      `- first\n  - \`${PLAN_PREFIX}1234\``,
      true,
      `${PLAN_PREFIX}1234`,
    ],
    [
      "nested settled artifact",
      `- first\n  - ${PLAN_PREFIX}1234`,
      false,
      `${PLAN_PREFIX}1234`,
    ],
    ["raw HTML open code", `See <code>${PLAN_PREFIX}`, true, null],
    [
      "raw HTML code continues while open",
      `See <code>${PLAN_PREFIX}1234`,
      true,
      null,
    ],
    [
      "raw HTML code closes",
      `See <code>${PLAN_PREFIX}1234</code>`,
      true,
      `${PLAN_PREFIX}1234`,
    ],
    [
      "raw HTML code is complete when settled",
      `See <code>${PLAN_PREFIX}1234`,
      false,
      `${PLAN_PREFIX}1234`,
    ],
    [
      "ellipsis terminates the path",
      `See ${PLAN_PREFIX}1234...`,
      true,
      `${PLAN_PREFIX}1234`,
    ],
    ["single final dot remains open", `See ${PLAN_PREFIX}1234.`, true, null],
    [
      "comma terminates the path",
      `See ${PLAN_PREFIX}1234,`,
      true,
      `${PLAN_PREFIX}1234`,
    ],
  ] as const)(
    "handles %s without malformed markdown crashes",
    (_name, markdown, isStreaming, expectedPath) => {
      const openFileLink = vi
        .fn<MarkdownLinkPolicy["openFileLink"]>()
        .mockReturnValue(true);
      const view = renderWithPolicy(
        markdown,
        stubPolicy(openFileLink),
        isStreaming,
      );
      const buttons = artifactButtons(view.container);
      expect(buttons).toHaveLength(expectedPath === null ? 0 : 1);
      if (expectedPath !== null) {
        fireEvent.click(buttons[0]);
        expect(openFileLink).toHaveBeenCalledWith({
          path: expectedPath,
          line: null,
          col: null,
          isDirectory: false,
          mustExist: false,
        });
      }
    },
  );

  it.each(["`", "``", "```"] as const)(
    "keeps spaced paths inside unfinished %s code plain until the matching close",
    (ticks) => {
      const openFileLink = vi
        .fn<MarkdownLinkPolicy["openFileLink"]>()
        .mockReturnValue(true);
      const policy = stubPolicy(openFileLink);
      const view = renderWithPolicy(`See ${ticks}${PLAN_PREFIX}`, policy, true);
      const openSteps = ["", "My", "My ", "My Plan", "My Plan.md"];
      if (ticks !== "`") openSteps.push("My Plan.md`");
      for (const step of openSteps) {
        view.rerender(
          <MarkdownLinkContext.Provider value={policy}>
            <AgentReferenceMarkdown
              isStreaming
              markdown={`See ${ticks}${PLAN_PREFIX}${step}`}
              proseSize="compact"
              quotable={false}
              components={null}
            />
          </MarkdownLinkContext.Provider>,
        );
        expect(artifactButtons(view.container)).toHaveLength(0);
      }
      view.rerender(
        <MarkdownLinkContext.Provider value={policy}>
          <AgentReferenceMarkdown
            isStreaming
            markdown={`See ${ticks}${PLAN_PREFIX}My Plan.md${ticks}`}
            proseSize="compact"
            quotable={false}
            components={null}
          />
        </MarkdownLinkContext.Provider>,
      );
      const button = artifactButtons(view.container)[0];
      expect(artifactButtons(view.container)).toHaveLength(1);
      fireEvent.click(button);
      expect(openFileLink).toHaveBeenCalledWith({
        path: `${PLAN_PREFIX}My Plan.md`,
        line: null,
        col: null,
        isDirectory: false,
        mustExist: false,
      });
    },
  );

  it("keeps an earlier completed path clickable before an open spaced double-backtick path", () => {
    const openFileLink = vi
      .fn<MarkdownLinkPolicy["openFileLink"]>()
      .mockReturnValue(true);
    const firstPath = `${PLAN_PREFIX}1234`;
    const view = renderWithPolicy(
      `First ${firstPath} and \`\`${PLAN_PREFIX}My Plan.md`,
      stubPolicy(openFileLink),
      true,
    );
    const buttons = artifactButtons(view.container);
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);
    expect(openFileLink).toHaveBeenCalledWith({
      path: firstPath,
      line: null,
      col: null,
      isDirectory: false,
      mustExist: false,
    });
  });
});
