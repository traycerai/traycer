import { setSegmentSource } from "@/stores/chats/segment-block-ids";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import {
  cleanup,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { useState, type ReactNode } from "react";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
import {
  ChatRetirementHoldContext,
  RETIREMENT_HOLD_SHORT,
} from "@/components/chat/composer/chat-retirement-hold-context";
import {
  OpenSubagentAsChatContext,
  queryOpenAsChatControl,
  type OpenSubagentAsChat,
} from "@/components/chat/segments/subagent-open-as-chat";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { CourierThreadContext } from "@/components/courier/courier-thread-context";
import {
  courierSegmentKey,
  type CourierThreadMarks,
} from "@/components/courier/courier-thread-marks";
import {
  courierBubbleTimeLabel,
  courierClockLabel,
} from "@/components/courier/courier-time-label";
import {
  usedReplyNextSteps,
  UsedReplyNextStepsContext,
  type UnsentPersonMessage,
} from "@/components/chat/segments/used-reply-next-steps";
import { LayoutOverrideContext } from "@/lib/layout-overrides";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { TooltipProvider } from "@/components/ui/tooltip";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { ExternalReplyStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  ConnectorProposalStamp,
  TriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { formatMessageTimeWithSeconds } from "@/lib/relative-time";
import type { AutonomousResumeTrigger } from "@traycer/protocol/persistence/epic/content-blocks";
import { useSubagentOpenStore } from "@/stores/chats/subagent-open-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import type {
  AssistantTurnMeta,
  ChatMessageRunState,
  ChatMessageStoppedInfo,
  FoldedBackgroundEvent,
  ApprovalSegment,
  MessageSegment,
  SubagentSegment as SubagentSegmentModel,
  ToolSegment,
} from "@/stores/composer/chat-store";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";

function render(ui: ReactNode) {
  return rtlRender(
    <TooltipProvider delayDuration={0}>
      <ChatExpansionTestProviders tileInstanceId="assistant-body-test-tile">
        {ui}
      </ChatExpansionTestProviders>
    </TooltipProvider>,
  );
}

let restoreClipboardMock = () => undefined;

afterEach(() => {
  restoreClipboardMock();
  restoreClipboardMock = () => undefined;
  cleanup();
  useDesktopDialogStore.getState().close();
  useSubagentOpenStore.getState().reset("assistant-body-test-tile");
  useDesktopDialogStore.setState({ reportIssueAvailable: false });
});

interface ClipboardMock {
  readonly writeText: Mock<(value: string) => Promise<void>>;
}

function installClipboardMock(): ClipboardMock {
  const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const writeText = vi.fn((_value: string) => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    writable: true,
    value: { writeText },
  });
  restoreClipboardMock = () => {
    if (descriptor === undefined) {
      Reflect.deleteProperty(navigator, "clipboard");
      return;
    }
    Object.defineProperty(navigator, "clipboard", descriptor);
  };
  return { writeText };
}

const TEXT_SEGMENT: MessageSegment = {
  id: "seg-1",
  kind: "text",
  markdown: "Here is the answer.",
  isStreaming: false,
};

const CONNECTOR_WARNING: MessageSegment = {
  kind: "provider_notice",
  id: "missing",
  noticeKind: "harness_message",
  status: "completed",
  title: "Connector unavailable",
  message: null,
  connectorMark: { name: "traycer_a2a", catalogueId: null },
  tone: "info",
  details: [],
  receipt: null,
  parentId: null,
};

const AUTONOMOUS_RESUME_SEGMENT: MessageSegment = {
  id: "seg-resume",
  kind: "autonomous_resume",
  triggers: [
    {
      kind: "monitor",
      title: "build watch",
      status: "completed",
      live: false,
      summary: "Build completed.",
      blockId: "monitor-1",
      outputFile: null,
      mcp: null,
      managedCommand: null,
      conversationMessage: null,
    },
  ],
};

const MCP_FAILED_RESUME_SEGMENT: MessageSegment = {
  id: "seg-resume-mcp",
  kind: "autonomous_resume",
  triggers: [
    {
      kind: "monitor",
      title: "ignored when mcp is set",
      status: "failed",
      live: false,
      summary: "Connection reset.",
      blockId: "mcp-1",
      outputFile: null,
      mcp: { serverName: "docs", toolName: "search" },
      managedCommand: null,
      conversationMessage: null,
    },
  ],
};

const ERROR_SEGMENT: MessageSegment = {
  id: "seg-2",
  kind: "error",
  hostTimestamp: null,
  message: "The provider stream ended unexpectedly.",
  recoverable: true,
  code: "PROVIDER_STREAM_ERROR",
  // No typed failure: this fixture is a plain provider-stream error, and the
  // fallback affordances on the row are gated on one being present.
  failure: null,
};

const PROMOTED_SUBAGENT_SEGMENT: SubagentSegmentModel = {
  id: "subagent-from-transcript",
  kind: "subagent",
  name: "reviewer",
  agentType: null,
  task: "Review the implementation",
  progressUpdates: [],
  result: null,
  isStreaming: false,
  endState: null,
  stopped: false,
  startedAt: null,
  durationMs: null,
  spawnToolCallId: null,
  parentId: null,
  workflowMeta: null,
  toolImageResults: [],
  children: [
    {
      id: "subagent-transcript-text",
      kind: "text",
      markdown: "Child transcript",
      isStreaming: false,
      parentId: "subagent-from-transcript",
    },
  ],
};

const STOPPED: ChatMessageStoppedInfo = {
  stoppedAt: 1_700_000_000_000,
  reason: "Stop requested by owner.",
  turnHadOutput: true,
  turnReplySegments: [
    {
      id: "seg-reply",
      kind: "text",
      markdown: "Here is the answer.",
      isStreaming: false,
    },
  ],
};

// A content-less boundary row whose turn genuinely never produced anything -
// the only shape that should render "Stopped before responding".
const STOPPED_NO_OUTPUT: ChatMessageStoppedInfo = {
  ...STOPPED,
  turnHadOutput: false,
  turnReplySegments: [],
};

const META: AssistantTurnMeta = {
  provider: "claude",
  providerLabel: "Claude Code",
  profileLabel: "Work",
  modelLabel: "Claude Sonnet 4",
  reasoningEffort: "high",
  reasoningEffortLabel: "High",
  serviceTier: null,
  serviceTierLabel: null,
  envCredentialVar: null,
  costUsd: null,
  costEstimated: false,
};

interface BodyPropsOverrides {
  readonly segments?: ReadonlyArray<MessageSegment>;
  readonly runState?: ChatMessageRunState | null;
  readonly elapsedStartedAt?: number;
  readonly turnHasOnlyAutonomousResumeSegments?: boolean;
  readonly showCompletionFooter?: boolean;
  readonly autonomousResumeOwed?: boolean;
  readonly completedAt?: number | null;
  readonly stopped?: ChatMessageStoppedInfo | null;
  readonly meta?: AssistantTurnMeta | null;
  readonly foldedBackgroundEvents?: ReadonlyArray<FoldedBackgroundEvent>;
}

function bodyProps(overrides: BodyPropsOverrides) {
  return {
    segments: overrides.segments ?? [],
    backgroundToolBlockIds: new Set<string>(),
    runState: overrides.runState ?? null,
    messageId: "assistant:turn-1",
    elapsedStartedAt: overrides.elapsedStartedAt ?? 0,
    turnHasOnlyAutonomousResumeSegments:
      overrides.turnHasOnlyAutonomousResumeSegments ?? false,
    autonomousResumeOwed: overrides.autonomousResumeOwed ?? false,
    foldedBackgroundEvents: overrides.foldedBackgroundEvents,
    showCompletionFooter: overrides.showCompletionFooter ?? true,
    pausedDurationMs: 0,
    pausedSinceMs: null,
    completedAt: overrides.completedAt ?? null,
    stopped: overrides.stopped ?? null,
    meta: overrides.meta ?? null,
    // No row in this file is the recovery anchor - every case here passes
    // `turnId={null}` as well, so nothing would render a rung group either
    // way. The anchor's own coverage is F11's projected-turn fixture, which
    // exercises the split this prop exists to survive.
    manualRungAnchorId: null,
    nextStepActions: null,
    forkAction: null,
    interviewDeliveryRetry: null,
    routingSettledNoticeId: null,
  };
}

describe("AssistantMessageBody autonomous resume rendering", () => {
  it("does not render an elapsed footer for an autonomous-resume notification without completion", () => {
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [AUTONOMOUS_RESUME_SEGMENT],
          turnHasOnlyAutonomousResumeSegments: true,
          showCompletionFooter: false,
          completedAt: 8_000,
        })}
      />,
    );

    expect(screen.queryByTestId("assistant-elapsed-footer")).toBeNull();
  });

  it('says "No reply · {elapsed}" inside the card for a completed silent autonomous resume', () => {
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [AUTONOMOUS_RESUME_SEGMENT],
          elapsedStartedAt: 3_000,
          turnHasOnlyAutonomousResumeSegments: true,
          completedAt: 8_000,
        })}
      />,
    );

    expect(screen.getByTestId("background-event-ending").textContent).toBe(
      "No reply · 5s",
    );
    expect(screen.queryByTestId("assistant-elapsed-footer")).toBeNull();
  });

  it("keeps a lone connector warning without a reply footer", () => {
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [CONNECTOR_WARNING],
          completedAt: 8_000,
        })}
      />,
    );
    expect(screen.getByText("Connector unavailable")).toBeTruthy();
    expect(screen.queryByTestId("assistant-elapsed-footer")).toBeNull();
  });

  it("keeps the silent resume ending below a connector warning", () => {
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [CONNECTOR_WARNING, AUTONOMOUS_RESUME_SEGMENT],
          elapsedStartedAt: 3_000,
          turnHasOnlyAutonomousResumeSegments: true,
          completedAt: 8_000,
        })}
      />,
    );
    expect(screen.getByTestId("background-event-ending").textContent).toBe(
      "No reply · 5s",
    );
  });

  it("does not infer a silent resume from one autonomous-resume-only slice", () => {
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [AUTONOMOUS_RESUME_SEGMENT],
          elapsedStartedAt: 3_000,
          turnHasOnlyAutonomousResumeSegments: false,
          completedAt: 8_000,
        })}
      />,
    );

    const footer = screen.getByTestId("assistant-elapsed-footer");
    expect(footer.textContent).toMatch(/ for 5s$/);
    expect(screen.queryByTestId("background-event-ending")).toBeNull();
  });

  it('ends a never-resumed notification\'s card with "Agent not resumed"', () => {
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [MCP_FAILED_RESUME_SEGMENT],
          turnHasOnlyAutonomousResumeSegments: true,
          showCompletionFooter: false,
          completedAt: 8_000,
        })}
      />,
    );

    expect(screen.getByText("Background MCP tool failed")).toBeTruthy();
    expect(screen.getByText("Agent not resumed")).toBeTruthy();
    expect(screen.queryByTestId("assistant-agent-not-resumed")).toBeNull();
    expect(screen.queryByTestId("assistant-elapsed-footer")).toBeNull();
  });

  it("keeps the card divider and normal footer when the resumed agent replied", () => {
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [AUTONOMOUS_RESUME_SEGMENT, TEXT_SEGMENT],
          elapsedStartedAt: 3_000,
          turnHasOnlyAutonomousResumeSegments: false,
          completedAt: 8_000,
        })}
      />,
    );

    expect(screen.getByText("Here is the answer.")).toBeTruthy();
    expect(screen.getByTestId("assistant-elapsed-footer").textContent).toMatch(
      / for 5s$/,
    );
    expect(screen.queryByText("Agent not resumed")).toBeNull();
  });

  it("lists the folded earlier events in the card and counts them in its foot", () => {
    const trigger: AutonomousResumeTrigger = {
      kind: "monitor",
      title: "build watch",
      status: "completed",
      live: false,
      summary: "Build completed.",
      blockId: "monitor-0",
      outputFile: null,
      mcp: null,
      managedCommand: null,
      conversationMessage: null,
    };
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [AUTONOMOUS_RESUME_SEGMENT],
          elapsedStartedAt: 3_000,
          turnHasOnlyAutonomousResumeSegments: true,
          completedAt: 8_000,
          foldedBackgroundEvents: [
            {
              key: "r1#0",
              trigger,
              ending: { kind: "no-reply", elapsedMs: 2_000 },
            },
          ],
        })}
      />,
    );

    expect(screen.getByText("No reply · 5s")).toBeTruthy();
    expect(screen.getByText("1 earlier event")).toBeTruthy();
  });

  it("holds the ending back while the resume is still owed", () => {
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [MCP_FAILED_RESUME_SEGMENT],
          turnHasOnlyAutonomousResumeSegments: true,
          showCompletionFooter: false,
          autonomousResumeOwed: true,
          completedAt: 8_000,
        })}
      />,
    );

    expect(screen.queryByText("Agent not resumed")).toBeNull();
    expect(screen.queryByTestId("background-event-ending")).toBeNull();
    expect(screen.queryByTestId("assistant-elapsed-footer")).toBeNull();
  });

  it('never says "Agent not resumed" on a stopped notification row', () => {
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [MCP_FAILED_RESUME_SEGMENT],
          turnHasOnlyAutonomousResumeSegments: true,
          showCompletionFooter: false,
          completedAt: 8_000,
          stopped: STOPPED,
        })}
      />,
    );

    expect(screen.queryByText("Agent not resumed")).toBeNull();
  });
});

describe("AssistantMessageBody promoted subagent controls", () => {
  it("opens by the transcript id and exposes that id's control for focus restoration", () => {
    const open = vi.fn<OpenSubagentAsChat>();
    const { container } = render(
      <OpenSubagentAsChatContext.Provider value={open}>
        <AssistantMessageBody
          turnId={null}
          {...bodyProps({ segments: [PROMOTED_SUBAGENT_SEGMENT] })}
        />
      </OpenSubagentAsChatContext.Provider>,
    );

    const button = screen.getByRole("button", { name: "Open as an agent" });
    fireEvent.click(button);

    expect(open).toHaveBeenCalledTimes(1);
    expect({
      openedId: open.mock.calls[0]?.[0],
      focusControl: queryOpenAsChatControl(
        container,
        PROMOTED_SUBAGENT_SEGMENT.id,
      ),
    }).toEqual({
      openedId: PROMOTED_SUBAGENT_SEGMENT.id,
      focusControl: button,
    });
  });
});

describe("AssistantMessageBody of a chat that another computer takes over", () => {
  /** Serves `cloud` first, and its parts as records of a computer on a press. */
  function TakenOver(props: { readonly cloud: readonly MessageSegment[] }) {
    const [segments, setSegments] = useState(props.cloud);
    const takeOver = () =>
      setSegments(
        props.cloud.map((segment) => {
          const own = { ...segment };
          setSegmentSource(own, "record-1");
          return own;
        }),
      );
    return (
      <>
        <button type="button" onClick={takeOver}>
          Take over
        </button>
        <AssistantMessageBody turnId={null} {...bodyProps({ segments })} />
      </>
    );
  }

  it("keeps each part of the turn mounted", () => {
    render(
      <OpenSubagentAsChatContext.Provider value={vi.fn()}>
        <TakenOver
          cloud={[TEXT_SEGMENT, PROMOTED_SUBAGENT_SEGMENT, ERROR_SEGMENT]}
        />
      </OpenSubagentAsChatContext.Provider>,
    );
    const drawn = () => [
      screen.getByText("Here is the answer."),
      screen.getByRole("button", { name: "Open as an agent" }),
      screen.getByText("The provider stream ended unexpectedly."),
    ];
    const before = drawn();

    fireEvent.click(screen.getByRole("button", { name: "Take over" }));

    const after = drawn();
    expect(after.map((element, at) => element === before[at])).toEqual([
      true,
      true,
      true,
    ]);
  });
});

describe("AssistantMessageBody reply-only promoted subagent", () => {
  it("offers Open as chat on a finished card with no nested activity", () => {
    const open = vi.fn<OpenSubagentAsChat>();
    const replyOnly: SubagentSegmentModel = {
      ...PROMOTED_SUBAGENT_SEGMENT,
      id: "reply-only-subagent",
      result: "All done.",
      children: [],
    };
    render(
      <OpenSubagentAsChatContext.Provider value={open}>
        <AssistantMessageBody
          turnId={null}
          {...bodyProps({ segments: [replyOnly] })}
        />
      </OpenSubagentAsChatContext.Provider>,
    );

    fireEvent.click(
      screen.getByTestId("subagent-open-as-chat-reply-only-subagent"),
    );

    expect(open).toHaveBeenCalledWith("reply-only-subagent");
  });
});

describe("AssistantMessageBody stopped turn rendering", () => {
  it('renders "Stopped · {elapsed}" with the stop glyph, not the natural-completion verb', () => {
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [TEXT_SEGMENT],
          elapsedStartedAt: 0,
          completedAt: 5_000,
          stopped: STOPPED,
        })}
      />,
    );

    const footer = screen.getByTestId("assistant-elapsed-footer");
    expect(footer.textContent).toBe("Stopped · 5s");
    expect(
      footer.querySelector('[data-testid="assistant-stop-badge"]'),
    ).not.toBeNull();
    expect(footer.querySelector("svg.lucide-sparkles")).toBeNull();
    expect(footer.querySelector("span.text-destructive")?.textContent).toBe(
      "Stopped",
    );
  });

  it('renders the natural "worked for" copy with no stop glyph when the turn was not stopped', () => {
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [TEXT_SEGMENT],
          elapsedStartedAt: 0,
          completedAt: 5_000,
          stopped: null,
        })}
      />,
    );

    const footer = screen.getByTestId("assistant-elapsed-footer");
    expect(footer.textContent).toMatch(/ for 5s$/);
    expect(footer.textContent).not.toMatch(/^Stopped/);
    expect(
      footer.querySelector('[data-testid="assistant-stop-badge"]'),
    ).toBeNull();
    expect(footer.querySelector("span.text-destructive")).toBeNull();
  });

  it("keeps the reply copy control alongside the stopped footer", () => {
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [TEXT_SEGMENT],
          elapsedStartedAt: 0,
          completedAt: 5_000,
          stopped: STOPPED,
        })}
      />,
    );

    expect(screen.getByTestId("assistant-elapsed-footer")).not.toBeNull();
    expect(screen.getByTestId("assistant-reply-copy")).not.toBeNull();
  });

  it('renders "Stopped before responding" instead of nothing for a turn that never produced output', () => {
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [],
          runState: null,
          stopped: STOPPED_NO_OUTPUT,
        })}
      />,
    );

    const note = screen.getByTestId("assistant-stopped-before-responding");
    expect(note.textContent).toBe("Stopped before responding");
    expect(
      note.querySelector('[data-testid="assistant-stop-badge"]'),
    ).not.toBeNull();
    expect(note.classList.contains("text-destructive")).toBe(true);
  });

  it("retains the resume notification alongside an unstarted stop boundary", () => {
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [AUTONOMOUS_RESUME_SEGMENT],
          turnHasOnlyAutonomousResumeSegments: true,
          completedAt: 5_000,
          stopped: STOPPED_NO_OUTPUT,
        })}
      />,
    );

    expect(
      screen.getByTestId("assistant-stopped-before-responding").textContent,
    ).toBe("Stopped before responding");
    expect(screen.getByText("Monitor completed")).not.toBeNull();
    expect(screen.getByText("Build completed.")).not.toBeNull();
    expect(screen.queryByTestId("assistant-elapsed-footer")).toBeNull();
  });

  it('renders the full "Stopped · {elapsed}" footer, not "Stopped before responding", on a content-less boundary row whose turn DID produce output elsewhere', () => {
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [],
          runState: null,
          elapsedStartedAt: 0,
          completedAt: 5_000,
          stopped: STOPPED,
        })}
      />,
    );

    expect(
      screen.queryByTestId("assistant-stopped-before-responding"),
    ).toBeNull();
    const footer = screen.getByTestId("assistant-elapsed-footer");
    expect(footer.textContent).toBe("Stopped · 5s");
  });

  it("restores the copy control on a content-less boundary row, copying the turn's reply text even though this row's own segments are empty", () => {
    const clipboard = installClipboardMock();
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [],
          runState: null,
          elapsedStartedAt: 0,
          completedAt: 5_000,
          stopped: STOPPED,
        })}
      />,
    );

    const copyButton = screen.getByTestId("assistant-reply-copy");
    fireEvent.click(copyButton);
    expect(clipboard.writeText).toHaveBeenCalledWith("Here is the answer.");
  });

  it("renders nothing for an empty, non-stopped, ended turn (unchanged baseline)", () => {
    const { container } = render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [],
          runState: null,
          stopped: null,
        })}
      />,
    );

    expect(container.firstChild).toBeNull();
  });

  it("shows the elapsed footer even when the turn's last segment is an error, once the turn is marked stopped", () => {
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [TEXT_SEGMENT, ERROR_SEGMENT],
          elapsedStartedAt: 0,
          completedAt: 5_000,
          stopped: STOPPED,
        })}
      />,
    );

    const footer = screen.getByTestId("assistant-elapsed-footer");
    expect(footer.textContent).toBe("Stopped · 5s");
  });

  it("keeps the error-ending footer suppressed when the same turn was not stopped (override does not leak)", () => {
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [TEXT_SEGMENT, ERROR_SEGMENT],
          elapsedStartedAt: 0,
          completedAt: 5_000,
          stopped: null,
        })}
      />,
    );

    expect(screen.queryByTestId("assistant-elapsed-footer")).toBeNull();
  });

  it("hands its row's turn to a non-anchor error segment's report", () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    render(
      <AssistantMessageBody
        turnId="turn:x"
        {...bodyProps({
          segments: [
            {
              id: "seg-host-row",
              kind: "error",
              message: "Boom",
              recoverable: false,
              code: null,
              failure: null,
              hostTimestamp: 1_700_000_123_456,
            },
          ],
        })}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
    const cause =
      useDesktopDialogStore.getState().reportIssueDraftContext
        ?.privateDiagnostics.cause;

    expect(cause?.turnId).toBe("turn:x");
    expect(cause?.hostTimestamp).toBe(1_700_000_123_456);
  });

  it("hands its row's turn to an error nested inside a subagent card's conversation", () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    render(
      <AssistantMessageBody
        turnId="turn:x"
        {...bodyProps({
          segments: [
            {
              ...PROMOTED_SUBAGENT_SEGMENT,
              children: [
                {
                  id: "nested-error",
                  kind: "error",
                  message: "Nested boom",
                  recoverable: false,
                  code: null,
                  failure: null,
                  hostTimestamp: 1_700_000_456_789,
                  parentId: PROMOTED_SUBAGENT_SEGMENT.id,
                },
              ],
            },
          ],
        })}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Subagent" }));
    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
    const cause =
      useDesktopDialogStore.getState().reportIssueDraftContext
        ?.privateDiagnostics.cause;

    expect(cause?.message).toBe("Nested boom");
    expect(cause?.turnId).toBe("turn:x");
    expect(cause?.hostTimestamp).toBe(1_700_000_456_789);
  });

  it("surfaces the stop reason and time in the elapsed footer's tooltip", async () => {
    const user = userEvent.setup();
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [TEXT_SEGMENT],
          elapsedStartedAt: 0,
          completedAt: 5_000,
          stopped: STOPPED,
        })}
      />,
    );

    const footer = screen.getByTestId("assistant-elapsed-footer");
    await user.tab();
    expect(document.activeElement).toBe(footer);

    // Radix renders the open tooltip's content twice - once positioned via
    // the popper portal, once as a visually-hidden accessibility clone - so
    // assert presence via `getAllByText` rather than the single-match query.
    await waitFor(() => {
      expect(
        screen.getAllByText("Stop requested by owner.").length,
      ).toBeGreaterThan(0);
    });
    expect(screen.getAllByText("Stopped").length).toBeGreaterThan(0);
  });

  it("shows the turn's profile snapshot in the elapsed footer tooltip", async () => {
    const user = userEvent.setup();
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [TEXT_SEGMENT],
          elapsedStartedAt: 0,
          completedAt: 5_000,
          meta: META,
        })}
      />,
    );

    const footer = screen.getByTestId("assistant-elapsed-footer");
    await user.tab();
    expect(document.activeElement).toBe(footer);

    await waitFor(() => {
      expect(screen.getAllByText("Profile").length).toBeGreaterThan(0);
    });
    expect(screen.getAllByText("Work").length).toBeGreaterThan(0);
  });

  it("names the recorded Traycer payer and preserves the label on a legacy turn", async () => {
    const user = userEvent.setup();
    const body = (profileLabel: string) => (
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [TEXT_SEGMENT],
          elapsedStartedAt: 0,
          completedAt: 5000,
          meta: { ...META, provider: "traycer", profileLabel },
        })}
      />
    );
    const view = render(body("Atlas"));
    await user.tab();
    expect(await screen.findAllByText("Paid by")).not.toHaveLength(0);
    expect(screen.getAllByText("Atlas").length).toBeGreaterThan(0);
    view.unmount();
    render(body("Local sign-in"));
    await user.tab();
    expect((await screen.findAllByText("Profile")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Local sign-in").length).toBeGreaterThan(0);
    expect(screen.queryByText("Paid by")).toBeNull();
  });

  // Ground truth for "what actually ran this turn". The profile label alone
  // answers that WRONG when a shell env credential outranked the sign-in, which
  // is exactly the state that made the original incident unreadable.
  it("annotates the profile row when an env credential bypassed the sign-in", async () => {
    const user = userEvent.setup();
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [TEXT_SEGMENT],
          elapsedStartedAt: 0,
          completedAt: 5_000,
          meta: {
            ...META,
            profileLabel: "Terminal account",
            envCredentialVar: "ANTHROPIC_API_KEY",
          },
        })}
      />,
    );

    const footer = screen.getByRole("button", { name: /for 5s/ });
    await user.tab();
    expect(document.activeElement).toBe(footer);

    await waitFor(() => {
      expect(screen.getAllByText("Profile").length).toBeGreaterThan(0);
    });
    // Annotated IN PLACE, not as a separate row: a reader who skims one line
    // still gets the true answer rather than the label's wrong one.
    expect(
      screen.getAllByText(
        "Terminal account (bypassed — env: ANTHROPIC_API_KEY)",
      ).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText("Terminal account")).toBeNull();
  });

  it("leaves the profile row bare when the sign-in was used", async () => {
    // Absence of the bracket is itself a claim - "the profile sign-in ran this"
    // - so a normal turn must not grow a badge, or the annotation above stops
    // meaning anything.
    const user = userEvent.setup();
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [TEXT_SEGMENT],
          elapsedStartedAt: 0,
          completedAt: 5_000,
          meta: { ...META, envCredentialVar: null },
        })}
      />,
    );

    const footer = screen.getByRole("button", { name: /for 5s/ });
    await user.tab();
    expect(document.activeElement).toBe(footer);

    await waitFor(() => {
      expect(screen.getAllByText("Profile").length).toBeGreaterThan(0);
    });
    expect(screen.getAllByText("Work").length).toBeGreaterThan(0);
    expect(screen.queryByText(/bypassed/)).toBeNull();
  });

  // Regression: the Profile row used to be gated on `profileLabel` alone, so a
  // turn with no resolvable anchor label dropped the row entirely - taking the
  // credential disclosure with it, on exactly the turns least able to explain
  // themselves.
  it("still discloses the credential when the turn has no profile label", async () => {
    const user = userEvent.setup();
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [TEXT_SEGMENT],
          elapsedStartedAt: 0,
          completedAt: 5_000,
          meta: {
            ...META,
            profileLabel: null,
            envCredentialVar: "ANTHROPIC_API_KEY",
          },
        })}
      />,
    );

    const footer = screen.getByRole("button", { name: /for 5s/ });
    await user.tab();
    expect(document.activeElement).toBe(footer);

    await waitFor(() => {
      expect(screen.getAllByText("Profile").length).toBeGreaterThan(0);
    });
    // States the credential directly rather than prefixing an empty label.
    expect(
      screen.getAllByText("env: ANTHROPIC_API_KEY (sign-in bypassed)").length,
    ).toBeGreaterThan(0);
  });
});

describe("AssistantMessageBody Timing tooltip section", () => {
  // Started/completed timestamps are taken relative to `Date.now()` at test
  // time (not a fixed epoch) so the day-scoping rule always resolves to "same
  // day" regardless of when this suite runs, and the expected string is
  // derived with `formatMessageTimeWithSeconds` (the exact function the
  // source calls) rather than a hard-coded literal - per the "no pinned
  // TZ/locale" trap.

  it("shows Started and Finished rows on a naturally completed turn's tooltip, and no Stopped section", async () => {
    const user = userEvent.setup();
    const startedAt = Date.now() - 130_000;
    const completedAt = Date.now();
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [TEXT_SEGMENT],
          elapsedStartedAt: startedAt,
          completedAt,
          meta: META,
        })}
      />,
    );

    const footer = screen.getByTestId("assistant-elapsed-footer");
    await user.tab();
    expect(document.activeElement).toBe(footer);

    await waitFor(() => {
      expect(screen.getAllByText("Started").length).toBeGreaterThan(0);
    });
    expect(screen.getAllByText("Finished").length).toBeGreaterThan(0);

    const now = Date.now();
    const expectedStarted = formatMessageTimeWithSeconds(startedAt, now);
    const expectedFinished = formatMessageTimeWithSeconds(completedAt, now);
    expect(screen.getAllByText(expectedStarted).length).toBeGreaterThan(0);
    expect(screen.getAllByText(expectedFinished).length).toBeGreaterThan(0);

    // Positive/negative pairing for the stopped-turn test below: a naturally
    // finished turn carries no "Stopped" section at all.
    expect(screen.queryByText("Stopped at")).toBeNull();
  });

  it("names the requested speed tier on the tooltip, and shows no Speed row without one", async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [TEXT_SEGMENT],
          elapsedStartedAt: Date.now() - 5_000,
          completedAt: Date.now(),
          meta: {
            ...META,
            serviceTier: "ultrafast",
            serviceTierLabel: "Ultrafast",
          },
        })}
      />,
    );
    await user.tab();
    await waitFor(() => {
      expect(screen.getAllByText("Speed").length).toBeGreaterThan(0);
    });
    expect(screen.getAllByText("Ultrafast").length).toBeGreaterThan(0);
    expect(screen.queryByText("Fast mode")).toBeNull();
    unmount();

    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [TEXT_SEGMENT],
          elapsedStartedAt: Date.now() - 5_000,
          completedAt: Date.now(),
          meta: META,
        })}
      />,
    );
    await user.tab();
    await waitFor(() => {
      expect(screen.getAllByText("Started").length).toBeGreaterThan(0);
    });
    expect(screen.queryByText("Speed")).toBeNull();
  });

  // The live pre-turn run indicator's `createdAt` is a synthetic sort anchor,
  // not a real send time (it can be epoch+1 on an empty transcript), so its
  // tooltip is wired with `startedAt={null}` and the whole Timing section is
  // gated on `startedAt !== null`. Paired with the test above: same
  // `meta: META`, reached through `AssistantRunIndicator` instead of the
  // elapsed footer. The Agent section is the positive arm proving the
  // tooltip really did mount - Timing's absence is a deliberate gate, not a
  // failure to open.
  it("shows no Timing section at all on the live pre-turn run indicator's hover card", async () => {
    const user = userEvent.setup();
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [],
          runState: "running",
          elapsedStartedAt: Date.now() - 45_000,
          meta: META,
        })}
      />,
    );

    const indicator = screen.getByTestId("assistant-run-indicator");
    await user.hover(indicator);

    await waitFor(() => {
      expect(screen.getAllByText("Agent").length).toBeGreaterThan(0);
    });
    expect(screen.queryByText("Timing")).toBeNull();
    expect(screen.queryByText("Started")).toBeNull();
    expect(screen.queryByText("Finished")).toBeNull();
  });

  // A stopped turn's `completedAt` is resolved to the stop instant itself
  // (`assistantTurnTiming`'s `stoppedAt ?? persisted`), so the tooltip prints
  // "Stopped at" INSTEAD OF "Finished" - not both - or the reader would see
  // one instant twice under two labels. Positive arm for "Finished" is the
  // naturally-completed test above; this one, with `stopped` flipped on,
  // must not show it.
  it('shows "Stopped at" in place of "Finished" on a stopped turn\'s tooltip, never the old "Time" label', async () => {
    const user = userEvent.setup();
    const startedAt = Date.now() - 60_000;
    const completedAt = Date.now();
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [TEXT_SEGMENT],
          elapsedStartedAt: startedAt,
          completedAt,
          stopped: STOPPED,
          meta: META,
        })}
      />,
    );

    const footer = screen.getByTestId("assistant-elapsed-footer");
    await user.tab();
    expect(document.activeElement).toBe(footer);

    await waitFor(() => {
      expect(screen.getAllByText("Stopped at").length).toBeGreaterThan(0);
    });
    expect(screen.queryByText("Time")).toBeNull();
    expect(screen.queryByText("Finished")).toBeNull();

    const now = Date.now();
    const expectedStoppedAt = formatMessageTimeWithSeconds(
      STOPPED.stoppedAt,
      now,
    );
    expect(screen.getAllByText(expectedStoppedAt).length).toBeGreaterThan(0);
  });

  // Paired with the test above: same stopped turn, one field flipped
  // (`reason: null`). The dedicated "Stopped" section header exists only to
  // carry the reason, so with no reason to show it must not render at all -
  // "Stopped at" already said everything the stop knows, up in Timing.
  it("omits the dedicated Stopped section header when a stopped turn carries no reason", async () => {
    const user = userEvent.setup();
    const stoppedNoReason: ChatMessageStoppedInfo = {
      ...STOPPED,
      reason: null,
    };
    const startedAt = Date.now() - 60_000;
    const completedAt = Date.now();
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [TEXT_SEGMENT],
          elapsedStartedAt: startedAt,
          completedAt,
          stopped: stoppedNoReason,
          meta: META,
        })}
      />,
    );

    const footer = screen.getByTestId("assistant-elapsed-footer");
    await user.tab();
    expect(document.activeElement).toBe(footer);

    await waitFor(() => {
      expect(screen.getAllByText("Stopped at").length).toBeGreaterThan(0);
    });
    // The footer's own visible "Stopped · Ns" label is a <span>, always
    // present once `stopped !== null`; the section header this test is about
    // is the tooltip's own `<div>`, so scope the query to that tag to avoid a
    // false negative from the unrelated footer text.
    expect(screen.queryByText("Stopped", { selector: "div" })).toBeNull();
    expect(screen.queryByText("Reason")).toBeNull();
  });

  // Regression coverage for the row-state-matrix change: a footer with no
  // agent metadata and no stop record used to render as a plain,
  // un-hoverable `<div>` with no card at all. It must now be a real tooltip
  // trigger whose card discloses Timing - the only section such a footer has.
  it("is hoverable and discloses Timing even with no agent metadata and no stop record", async () => {
    const user = userEvent.setup();
    const startedAt = Date.now() - 10_000;
    const completedAt = Date.now();
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [TEXT_SEGMENT],
          elapsedStartedAt: startedAt,
          completedAt,
          meta: null,
          stopped: null,
        })}
      />,
    );

    const footer = screen.getByTestId("assistant-elapsed-footer");
    await user.tab();
    expect(document.activeElement).toBe(footer);

    await waitFor(() => {
      expect(screen.getAllByText("Timing").length).toBeGreaterThan(0);
    });
    expect(screen.getAllByText("Started").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Finished").length).toBeGreaterThan(0);
    // No agent metadata, so no Agent section - Timing is the only content.
    expect(screen.queryByText("Agent")).toBeNull();
    expect(screen.queryByText("Provider")).toBeNull();
  });
});

const SHARED_ID = "shared-id";

const SHARED_TOOL: ToolSegment = {
  id: SHARED_ID,
  kind: "tool",
  toolName: "run_command",
  inputSummary: "echo tool-row-text",
  inputDetail: null,
  taskTodoItems: null,
  error: null,
  agentMessageSend: null,
  managedCommand: null,
  agentMessageReceipt: null,
  agentMessageDelivery: null,
  botSendReceipt: null,
  status: "completed",
  isStreaming: false,
  endState: null,
  stopped: false,
  progress: null,
  backgroundOutput: null,
  backgroundTask: null,
  startedAt: 0,
  durationMs: null,
  parentId: null,
  imageResults: [],
  artifact: null,
  mcpApp: null,
  feedbackDraft: null,
};

const SHARED_APPROVAL: ApprovalSegment = {
  id: SHARED_ID,
  kind: "approval",
  toolName: "run_command",
  description: "approval-row-description",
  inputSummary: null,
  inputDetail: null,
  decision: { approved: true, reason: "approval-row-reason" },
};

describe("AssistantMessageBody shared block ids", () => {
  it("renders a tool and an approval sharing one id, with no duplicate-key warning", () => {
    const errors = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({ segments: [SHARED_TOOL, SHARED_APPROVAL] })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Ran 1 command/ }));

    expect(screen.getByText("echo tool-row-text")).toBeTruthy();
    expect(screen.getByText("Allowed once")).toBeTruthy();
    const sameKey = errors.mock.calls.filter((call) =>
      call.some((arg) => typeof arg === "string" && arg.includes("same key")),
    );
    expect(sameKey).toEqual([]);
    errors.mockRestore();
  });
});

function decidedApproval(approved: boolean): ApprovalSegment {
  return {
    id: "decided-approval",
    kind: "approval",
    toolName: "Bash",
    description: "Install the dependencies",
    inputSummary: "bun install",
    inputDetail: deriveToolInputDetail("bash", { command: "bun install" }),
    decision: { approved, reason: null },
  };
}

const DISMISSED_CONNECTOR_PROPOSAL: ConnectorProposalStamp = {
  catalogueId: "slack",
  reason: "Send updates to Slack.",
  dismissed: true,
};

const DISMISSED_TRIGGER_PROPOSAL: TriggerProposalStamp = {
  catalogueId: "sentry",
  scopeKey: "project:checkout-web",
  scopeLabel: "checkout-web",
  eventKind: "issue.created",
  filters: { levels: ["fatal"] },
  reason: "Find fatal checkout errors.",
  installSnapshot: { state: "connected", installKeys: ["sentry-install-a"] },
  dismissed: true,
};

const PENDING_TRIGGER_PROPOSAL: TriggerProposalStamp = {
  ...DISMISSED_TRIGGER_PROPOSAL,
  dismissed: false,
};

function proposalTool(
  id: string,
  proposal: {
    readonly connectorProposal?: ConnectorProposalStamp;
    readonly triggerProposal?: TriggerProposalStamp;
  },
): ToolSegment {
  return {
    ...personSend(id, "", 1),
    toolName: "proposal",
    agentMessageSend: null,
    ...proposal,
  };
}

function renderProposalBody(ui: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
  );
}

function focusedProposalSegments(
  segments: ReadonlyArray<MessageSegment>,
): ReadonlyArray<MessageSegment> {
  const rows = projectCourierTranscript({
    messages: [
      { ...makeMessage(0, "user"), content: "Set up the integrations." },
      { ...makeMessage(1, "assistant"), segments: [...segments] },
    ],
    judgingApprovalIds: new Set(),
    exchangePeers: NO_EXCHANGE_PEERS,
  });
  const assistant = rows.find((row) => row.role === "assistant");
  if (assistant === undefined || assistant.role !== "assistant") {
    throw new Error("Expected the projected bot conversation row.");
  }
  return assistant.segments;
}

describe("AssistantMessageBody proposal cards in a bot conversation", () => {
  it("mounts pending proposal cards in source order inside Focused request bubbles", () => {
    const segments = focusedProposalSegments([
      personSend("send-before-connector", "First update.", 1),
      proposalTool("ordinary-before-connector", {}),
      proposalTool("connector-proposal", {
        connectorProposal: {
          ...DISMISSED_CONNECTOR_PROPOSAL,
          dismissed: false,
        },
      }),
      personSend("send-between-proposals", "Second update.", 2),
      proposalTool("ordinary-before-trigger", {}),
      proposalTool("trigger-proposal", {
        triggerProposal: PENDING_TRIGGER_PROPOSAL,
      }),
      personSend("send-after-trigger", "Final update.", 3),
    ]);
    const view = renderProposalBody(
      <CourierSkinContext value>
        <AssistantMessageBody turnId={null} {...bodyProps({ segments })} />
      </CourierSkinContext>,
    );

    const blockIds = Array.from(
      view.container.querySelectorAll<HTMLElement>("[data-block-id]"),
      (anchor) => anchor.dataset.blockId,
    );
    expect(blockIds).toEqual([
      "send-before-connector",
      "connector-proposal",
      "send-between-proposals",
      "trigger-proposal",
      "send-after-trigger",
    ]);
    const cards = screen.getAllByTestId(/^(connector|trigger)-proposal$/);
    expect(cards.map((card) => card.getAttribute("data-testid"))).toEqual([
      "connector-proposal",
      "trigger-proposal",
    ]);
    for (const card of cards) {
      expect(card.closest("[data-request-card]")).not.toBeNull();
    }
    expect(screen.queryByText("Needs you")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^(Connect|Dismiss|Allow)$/ }),
    ).toBeNull();
  });

  it("keeps dismissed proposals visible as settled requests in both views", () => {
    const segments: ReadonlyArray<MessageSegment> = [
      proposalTool("connector-proposal", {
        connectorProposal: DISMISSED_CONNECTOR_PROPOSAL,
      }),
      proposalTool("trigger-proposal", {
        triggerProposal: DISMISSED_TRIGGER_PROPOSAL,
      }),
    ];
    renderProposalBody(
      <CourierSkinContext value>
        <AssistantMessageBody turnId={null} {...bodyProps({ segments })} />
      </CourierSkinContext>,
    );

    const cards = screen.getAllByTestId(/^(connector|trigger)-proposal$/);
    expect(cards.map((card) => card.getAttribute("data-testid"))).toEqual([
      "connector-proposal",
      "trigger-proposal",
    ]);
    expect(screen.getAllByText("Dismissed")).toHaveLength(2);
    for (const card of cards) {
      expect(card.closest("[data-request-card]")).not.toBeNull();
    }

    cleanup();
    renderProposalBody(
      <CourierSkinContext value={false}>
        <AssistantMessageBody turnId={null} {...bodyProps({ segments })} />
      </CourierSkinContext>,
    );
    expect(screen.getByTestId("connector-proposal")).toBeTruthy();
    expect(screen.getByTestId("trigger-proposal")).toBeTruthy();
    expect(screen.getAllByText("Dismissed")).toHaveLength(2);
  });
});

describe("AssistantMessageBody decided approvals in a bot's chat", () => {
  it.each([
    { approved: true, verdict: "Allowed once" },
    { approved: false, verdict: "Denied" },
  ])(
    "draws a decision of approved=$approved as a settled line with its command",
    ({ approved, verdict }) => {
      render(
        <CourierSkinContext value>
          <AssistantMessageBody
            turnId={null}
            {...bodyProps({ segments: [decidedApproval(approved)] })}
          />
        </CourierSkinContext>,
      );

      // A decided approval folds into the turn's activity group; open it.
      fireEvent.click(screen.getByRole("button", { name: /1 request/ }));
      expect(screen.getByText(verdict)).toBeTruthy();
      // The command shows on the line and again in the folded card.
      expect(screen.getAllByText("bun install").length).toBeGreaterThan(0);
    },
  );
});

describe("AssistantMessageBody, a bot's message to the person in the Detailed view", () => {
  function sendTo(receiverAgentId: string): ToolSegment {
    return {
      id: `send-${receiverAgentId}`,
      kind: "tool",
      toolName: "mcp__traycer_a2a__traycer_send_message",
      inputSummary: null,
      inputDetail: null,
      taskTodoItems: null,
      error: null,
      agentMessageSend: {
        receiverAgentId,
        message: "The migration is done; nothing else is needed.",
        responseId: null,
        expectReply: false,
      },
      managedCommand: null,
      agentMessageReceipt: null,
      agentMessageDelivery: null,
      botSendReceipt: null,
      status: "completed",
      isStreaming: false,
      endState: null,
      stopped: false,
      progress: null,
      backgroundOutput: null,
      backgroundTask: false,
      imageResults: [],
      artifact: null,
      mcpApp: null,
      feedbackDraft: null,
      startedAt: 1,
      durationMs: null,
      parentId: null,
    };
  }

  it("copies a finished reply consisting only of a message to the person", () => {
    const clipboard = installClipboardMock();
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [personSend("answer", "The report is ready.", 1)],
          completedAt: 5_000,
        })}
      />,
    );

    fireEvent.click(screen.getByTestId("assistant-reply-copy"));
    expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith(
      "The report is ready.",
    );
  });

  it("copies each visible occurrence in order, skipping failed and agent sends", () => {
    const clipboard = installClipboardMock();
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [
            TEXT_SEGMENT,
            personSend("answer", "There are 247 rows.", 1),
            sendTo("agent-receiver-1"),
            { ...personSend("failed", "Draft.", 2), status: "errored" },
            personSend("repeat", TEXT_SEGMENT.markdown, 3),
            { ...TEXT_SEGMENT, id: "last", markdown: "Done." },
          ],
          completedAt: 5_000,
        })}
      />,
    );

    expect(screen.getAllByText(TEXT_SEGMENT.markdown)).toHaveLength(2);
    fireEvent.click(screen.getByTestId("assistant-reply-copy"));
    expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith(
      "Here is the answer.\n\nThere are 247 rows.\n\nHere is the answer.\n\nDone.",
    );
  });

  it("shows the message inline as plain text, beside the turn's own text, with no card", () => {
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [TEXT_SEGMENT, sendTo(COURIER_PERSON_RECIPIENT)],
        })}
      />,
    );

    const message = screen.getByTestId("person-message-text");
    // What is seen, skipping the screen-reader-only label the card's words
    // became: the message alone.
    const seen = [...message.children]
      .filter((child) => !child.classList.contains("sr-only"))
      .map((child) => child.textContent);
    expect(seen).toEqual(["The migration is done; nothing else is needed."]);
    expect(message.querySelector(".sr-only")?.textContent).toBe("Sent message");
    expect(screen.getByText("Here is the answer.")).toBeTruthy();
    expect(screen.queryByText("Message to you")).toBeNull();
    expect(screen.queryByRole("button", { name: /Sent message/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy message" })).toBeNull();
    // Not folded into an activity group either: no group header to open.
    expect(
      screen.queryByRole("button", { name: /request|tool call/i }),
    ).toBeNull();
  });

  it("keeps a message to an agent as its card", () => {
    render(
      <AssistantMessageBody
        turnId={null}
        {...bodyProps({
          segments: [TEXT_SEGMENT, sendTo("agent-receiver-1")],
        })}
      />,
    );

    expect(screen.queryByTestId("person-message-text")).toBeNull();
    expect(screen.getByRole("button", { name: /Sent message/ })).toBeTruthy();
  });
});

type ExternalReplyStatus = ExternalReplyStamp["status"];
type ExternalReplySource = "person send" | "recovery text";
type ExternalReplySurface = "Detailed" | "Courier";

function stampedReplySegment(
  source: ExternalReplySource,
  status: ExternalReplyStatus,
): MessageSegment {
  const externalReply: ExternalReplyStamp = {
    sendId: "external-send-1",
    status,
  };
  if (source === "recovery text") {
    return {
      id: "external-recovery-text",
      kind: "text",
      markdown: "The event was accepted.",
      sentAt: 4_200,
      externalReply,
      isStreaming: false,
    };
  }
  return {
    id: "external-person-send",
    kind: "tool",
    toolName: "mcp__traycer_a2a__traycer_send_message",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message: "The event was accepted.",
      responseId: null,
      expectReply: false,
    },
    externalReply,
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: "completed",
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    startedAt: 4_200,
    durationMs: null,
    parentId: null,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
  };
}

function courierRenderedSegment(segment: MessageSegment): MessageSegment {
  const message = {
    ...makeMessage(1, "assistant"),
    segments: [segment],
    completedAt: 5_000,
  };
  const projected = projectCourierTranscript({
    exchangePeers: NO_EXCHANGE_PEERS,
    messages: [message],
    judgingApprovalIds: new Set(),
  });
  const projectedRow = projected.at(0);
  if (projectedRow === undefined)
    throw new Error(
      "The external reply segment was not projected for Courier.",
    );
  const visibleSegment = projectedRow.segments.at(0);
  if (visibleSegment === undefined)
    throw new Error(
      "The external reply segment was not projected for Courier.",
    );
  return visibleSegment;
}

const COURIER_BUBBLE_AT = new Date(2026, 5, 10, 11, 7).getTime();

function courierMarksFor(segmentId: string): CourierThreadMarks {
  return {
    dayBefore: new Map(),
    botBubbleTime: new Map([
      [
        courierSegmentKey("assistant:turn-1", segmentId),
        {
          at: COURIER_BUBBLE_AT,
          label: courierClockLabel(COURIER_BUBBLE_AT),
        },
      ],
    ]),
    personBubbleTime: new Map(),
    afterRunEnd: new Set(),
    group: false,
    botFace: false,
    authorStart: new Set(),
    otherPersonRows: new Map(),
    cardRunTime: new Map(),
    unreadFrom: null,
    unreadReply: null,
    unreadCount: 0,
    unreadMore: false,
  };
}

function externalReplyView(
  source: ExternalReplySource,
  surface: ExternalReplySurface,
  status: ExternalReplyStatus,
) {
  const sourceSegment = stampedReplySegment(source, status);
  const segment =
    surface === "Courier"
      ? courierRenderedSegment(sourceSegment)
      : sourceSegment;
  return (
    <CourierSkinContext value={surface === "Courier"}>
      <CourierThreadContext.Provider value={courierMarksFor(segment.id)}>
        <AssistantMessageBody
          turnId={null}
          {...bodyProps({
            segments: [segment],
            elapsedStartedAt: 0,
            completedAt: 5_000,
          })}
        />
      </CourierThreadContext.Provider>
    </CourierSkinContext>
  );
}

describe("external reply status across Detailed and Courier surfaces", () => {
  it.each([
    { source: "person send" as const, surface: "Detailed" as const },
    { source: "recovery text" as const, surface: "Detailed" as const },
    { source: "person send" as const, surface: "Courier" as const },
    { source: "recovery text" as const, surface: "Courier" as const },
  ])(
    "$source updates its refused badge in $surface without moving the visible time",
    ({ source, surface }) => {
      const { rerender } = render(externalReplyView(source, surface, "queued"));
      const readVisibleTime = (): string =>
        surface === "Courier"
          ? screen.getByText(
              courierBubbleTimeLabel(COURIER_BUBBLE_AT, Date.now()),
            ).textContent
          : screen.getByTestId("assistant-elapsed-footer").textContent;
      const initialTime = readVisibleTime();
      expect(initialTime).not.toBe("");
      expect(screen.queryByText("not delivered")).toBeNull();

      rerender(externalReplyView(source, surface, "refused"));
      expect(screen.getByText("not delivered")).toBeTruthy();
      expect(readVisibleTime()).toBe(initialTime);

      for (const status of ["posted", "unknown"] as const) {
        rerender(externalReplyView(source, surface, status));
        expect(screen.queryByText("not delivered")).toBeNull();
        expect(readVisibleTime()).toBe(initialTime);
      }
    },
  );
});

describe("AssistantMessageBody, the time inside a bot's bubble", () => {
  const SENT_AT = new Date(2026, 5, 10, 10, 30).getTime();
  const MARKS: CourierThreadMarks = {
    dayBefore: new Map(),
    botBubbleTime: new Map([
      [
        courierSegmentKey("assistant:turn-1", TEXT_SEGMENT.id),
        { at: SENT_AT, label: courierClockLabel(SENT_AT) },
      ],
    ]),
    personBubbleTime: new Map(),
    afterRunEnd: new Set(),
    cardRunTime: new Map(),
    group: false,
    botFace: false,
    authorStart: new Set(),
    otherPersonRows: new Map(),
    unreadFrom: null,
    unreadReply: null,
    unreadCount: 0,
    unreadMore: false,
  };

  function Bubble(props: {
    readonly skin: boolean;
    readonly hidden: boolean;
  }): ReactNode {
    return (
      <LayoutOverrideContext
        value={
          props.hidden ? { values: { timestamps: { shown: "hidden" } } } : {}
        }
      >
        <CourierThreadContext value={MARKS}>
          <CourierSkinContext value={props.skin}>
            <AssistantMessageBody
              turnId={null}
              {...bodyProps({ segments: [TEXT_SEGMENT] })}
            />
          </CourierSkinContext>
        </CourierThreadContext>
      </LayoutOverrideContext>
    );
  }

  it("is a <time> naming the instant, read after the bubble's text", () => {
    render(<Bubble skin hidden={false} />);

    const time = screen.getByText(courierBubbleTimeLabel(SENT_AT, Date.now()));
    expect(time.tagName).toBe("TIME");
    expect(time.getAttribute("datetime")).toBe(new Date(SENT_AT).toISOString());
    expect(
      screen.getByText(TEXT_SEGMENT.markdown).compareDocumentPosition(time) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("is drawn muted, in small tabular type, with no bar over the bubble", () => {
    render(<Bubble skin hidden={false} />);

    const stamp = screen.getByTestId("courier-bubble-stamp");
    expect(stamp.className).toContain("text-ui-xs");
    expect(stamp.className).toContain("tabular-nums");
    expect(stamp.className).toContain("text-muted-foreground");
    expect(stamp.className).not.toContain("text-foreground");
    expect(screen.queryByTestId("courier-sending-bar")).toBeNull();
  });

  it("keeps no fixed room for the bot's time", () => {
    const { container } = render(<Bubble skin hidden={false} />);

    const frame = container.querySelector<HTMLElement>(
      "[data-courier-stamp-frame]",
    );
    expect(frame?.style.getPropertyValue("--courier-stamp-width")).toBe("auto");
    expect(frame?.style.getPropertyValue("--courier-stamp")).toBe(
      JSON.stringify(courierBubbleTimeLabel(SENT_AT, Date.now())),
    );
  });

  it("is hidden by the Layout timestamps setting, and absent in the Detailed view", () => {
    const { rerender } = render(<Bubble skin hidden />);
    expect(screen.queryByTestId("courier-bubble-stamp")).toBeNull();
    expect(document.querySelector("time")).toBeNull();

    rerender(<Bubble skin={false} hidden={false} />);
    expect(screen.queryByTestId("courier-bubble-stamp")).toBeNull();
  });
});

describe("the next steps a bot's reply offers", () => {
  const STEPS = ["Go ahead", "Hold off"];
  const SOURCE = stampedReplySegment("person send", "posted");
  const REPLY_WITH_STEPS: MessageSegment =
    SOURCE.kind === "tool" ? { ...SOURCE, nextSteps: STEPS } : SOURCE;
  const REPLY_AT_100: MessageSegment =
    REPLY_WITH_STEPS.kind === "tool"
      ? { ...REPLY_WITH_STEPS, startedAt: 100 }
      : REPLY_WITH_STEPS;

  /** The reply in the chat of a busy bot, which queues what is sent. */
  function BusyChat(props: {
    readonly surface: ExternalReplySurface;
    readonly onSend: (option: { id: string; prompt: string }) => boolean;
  }): ReactNode {
    const [queued, setQueued] = useState<ReadonlyArray<UnsentPersonMessage>>(
      [],
    );
    const used = usedReplyNextSteps(
      [{ ...makeMessage(0, "assistant"), segments: [REPLY_AT_100] }],
      queued,
    );
    return (
      <>
        <button type="button" onClick={() => setQueued([])}>
          Cancel queued
        </button>
        <UsedReplyNextStepsContext value={used}>
          {replyView(props.surface, REPLY_AT_100, {
            canSend: true,
            onSend: (step) => {
              const sent = props.onSend(step);
              if (sent) setQueued([{ text: step.prompt, sentAt: 200 }]);
              return sent;
            },
          })}
        </UsedReplyNextStepsContext>
      </>
    );
  }

  function isOff(name: string): boolean {
    return screen.getByRole("button", { name }).hasAttribute("disabled");
  }

  function replyView(
    surface: ExternalReplySurface,
    segment: MessageSegment,
    nextStepActions: {
      readonly canSend: boolean;
      readonly onSend: (option: { id: string; prompt: string }) => boolean;
    },
  ) {
    const shown =
      surface === "Courier" ? courierRenderedSegment(segment) : segment;
    return (
      <CourierSkinContext value={surface === "Courier"}>
        <CourierThreadContext.Provider value={courierMarksFor(shown.id)}>
          <AssistantMessageBody
            turnId={null}
            {...bodyProps({
              segments: [shown],
              completedAt: 5_000,
            })}
            nextStepActions={nextStepActions}
          />
        </CourierThreadContext.Provider>
      </CourierSkinContext>
    );
  }

  it.each(["Courier", "Detailed"] as const)(
    "send a step as the person's message when clicked in the %s view, once, then show it used while the others stay usable",
    (surface) => {
      const onSend = vi.fn(() => true);
      render(<BusyChat surface={surface} onSend={onSend} />);

      fireEvent.click(screen.getByRole("button", { name: "Go ahead" }));
      fireEvent.click(screen.getByRole("button", { name: "Go ahead" }));

      expect(onSend).toHaveBeenCalledExactlyOnceWith({
        id: "0",
        prompt: "Go ahead",
      });
      expect(STEPS.map(isOff)).toEqual([true, false]);
      expect(
        screen.getByRole("button", { name: "Copy next step: Hold off" }),
      ).toBeTruthy();
    },
  );

  it.each(["Courier", "Detailed"] as const)(
    "can be pressed again in the %s view once the queued message is cancelled",
    (surface) => {
      const onSend = vi.fn(() => true);
      render(<BusyChat surface={surface} onSend={onSend} />);

      fireEvent.click(screen.getByRole("button", { name: "Go ahead" }));
      expect(STEPS.map(isOff)).toEqual([true, false]);
      fireEvent.click(screen.getByRole("button", { name: "Cancel queued" }));

      expect(STEPS.map(isOff)).toEqual([false, false]);
      fireEvent.click(screen.getByRole("button", { name: "Go ahead" }));
      expect(onSend).toHaveBeenCalledTimes(2);
    },
  );

  it.each(["Courier", "Detailed"] as const)(
    "are disabled in the %s view while the chat cannot send",
    (surface) => {
      render(
        replyView(surface, REPLY_WITH_STEPS, {
          canSend: false,
          onSend: () => true,
        }),
      );

      for (const name of STEPS) {
        expect(
          screen.getByRole<HTMLButtonElement>("button", { name }).disabled,
        ).toBe(true);
      }
    },
  );

  it("sit under the Courier bubble, outside its border, and under the text in the Detailed view", () => {
    const actions = { canSend: true, onSend: () => true };
    const courier = render(replyView("Courier", REPLY_WITH_STEPS, actions));
    const bubble = courier.container.querySelector("[data-courier-bubble]");
    const steps = screen.getByTestId("traycer-next-steps");
    expect(bubble).not.toBeNull();
    expect(bubble?.contains(steps)).toBe(false);
    expect(
      bubble?.compareDocumentPosition(steps) ===
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(true);
    courier.unmount();

    render(replyView("Detailed", REPLY_WITH_STEPS, actions));
    const message = screen.getByTestId("person-message-text");
    expect(message.contains(screen.getByTestId("traycer-next-steps"))).toBe(
      true,
    );
  });

  it.each(["Courier", "Detailed"] as const)(
    "draw no buttons in the %s view for a reply that offers none",
    (surface) => {
      render(
        replyView(surface, stampedReplySegment("person send", "posted"), {
          canSend: true,
          onSend: () => true,
        }),
      );

      expect(screen.queryByTestId("traycer-next-steps")).toBeNull();
    },
  );

  it.each(["Courier", "Detailed"] as const)(
    "keeps a repeated offer available on the later record in %s",
    (surface) => {
      if (REPLY_AT_100.kind !== "tool") throw new Error("expected reply");
      const first = { ...REPLY_AT_100 };
      const later = { ...first, startedAt: 300 };
      setSegmentSource(first, "first");
      setSegmentSource(later, "later");
      const used = usedReplyNextSteps(
        [
          { ...makeMessage(0, "assistant"), segments: [first] },
          { ...makeMessage(1, "user"), content: "Go ahead", createdAt: 200 },
          { ...makeMessage(2, "assistant"), segments: [later] },
        ],
        [],
      );
      const actions = { canSend: true, onSend: vi.fn(() => true) };
      render(
        <UsedReplyNextStepsContext value={used}>
          {replyView(surface, first, actions)}
          {replyView(surface, later, actions)}
        </UsedReplyNextStepsContext>,
      );
      const buttons = screen.getAllByRole<HTMLButtonElement>("button", {
        name: "Go ahead",
      });
      expect(buttons.map((button) => button.disabled)).toEqual([true, false]);
      fireEvent.click(buttons[1]);
      expect(actions.onSend).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["Courier", "Detailed"] as const)(
    "show a step the person already sent as used in the %s view, with no click",
    (surface) => {
      const used = usedReplyNextSteps(
        [
          { ...makeMessage(0, "assistant"), segments: [REPLY_AT_100] },
          { ...makeMessage(1, "user"), content: "Go ahead", createdAt: 200 },
        ],
        [],
      );
      render(
        <UsedReplyNextStepsContext value={used}>
          {replyView(surface, REPLY_AT_100, {
            canSend: true,
            onSend: () => true,
          })}
        </UsedReplyNextStepsContext>,
      );

      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Go ahead" })
          .disabled,
      ).toBe(true);
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Hold off" })
          .disabled,
      ).toBe(false);
    },
  );
});

describe("AssistantRunIndicator retirement hold", () => {
  afterEach(cleanup);

  it("shows Waiting with the retirement hold tooltip while waiting for the previous run to stop", async () => {
    const user = userEvent.setup();
    render(
      <ChatRetirementHoldContext value>
        <AssistantMessageBody
          turnId={null}
          {...bodyProps({ runState: "running" })}
        />
      </ChatRetirementHoldContext>,
    );

    const indicator = screen.getByTestId("assistant-run-indicator");
    expect(indicator.textContent).toContain("Waiting");
    await user.hover(indicator);
    expect(await screen.findByRole("tooltip")).toHaveProperty(
      "textContent",
      RETIREMENT_HOLD_SHORT,
    );
  });

  it("keeps Stopping even while a retirement hold is active", () => {
    render(
      <ChatRetirementHoldContext value>
        <AssistantMessageBody
          turnId={null}
          {...bodyProps({ runState: "stopping" })}
        />
      </ChatRetirementHoldContext>,
    );

    const indicator = screen.getByTestId("assistant-run-indicator");
    expect(indicator.textContent).toContain("Stopping");
    expect(indicator.textContent).not.toContain("Waiting");
  });
});
