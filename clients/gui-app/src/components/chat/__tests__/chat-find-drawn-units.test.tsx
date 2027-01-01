import { segmentKey, setSegmentSource } from "@/stores/chats/segment-block-ids";
import "../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect, type ReactNode } from "react";
import { findTextMatches } from "@traycer/protocol/common/find-text";
import { triedEventContent } from "@traycer/protocol/host/courier/tried-event";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import {
  buildChatFindRows,
  chatFindAnnotationsUnitId,
  chatFindPrQuotesUnitId,
  chatFindMessageContentUnitId,
  chatFindMessageSenderUnitId,
  chatFindNextStepsUnitId,
  chatFindOmittedFilesUnitId,
  chatFindSegmentUnitId,
  chatFindBackgroundCommandUnitId,
  chatFindGoalUnitId,
  type ChatFindUnit,
} from "@/components/chat/chat-find";
import type { ChatCollapsibleKey } from "@/components/chat/chat-collapsible-key";
import { queryMountedChatFindUnit } from "@/components/chat/chat-find-highlighter";
import { ChatMessage } from "@/components/chat/chat-message";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { pastEventFindUnitId } from "@/components/chat/segments/past-events";
import { joinIncidentsAcrossRows } from "@/components/courier/courier-incidents";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ChatTitleKindContext } from "@/lib/bots-in-tasks/chat-title-kind-context";
import { drawnTextMatches } from "@/lib/find-engine/drawn-text-lines";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useSetChatFindForcedOpen } from "@/stores/chats/chat-find-force-store-context";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type {
  ChatMessage as ChatMessageModel,
  MessageSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";
import { ChatExpansionTestProviders } from "./chat-expansion-test-providers";
import { ForceOpenHandle, type ForceOpen } from "./chat-find-drawn-units";
import { makeMessage } from "./chat-message-fixtures";
import { sendTool } from "./chat-messages-old-history-helpers";
import { PLAIN_FIND_RENDERING } from "./chat-find-rendering-fixture";
import {
  INCIDENT,
  incidentMessage,
  offerSegment,
  recentIncidents,
  waitedIncidents,
} from "./incident-fixtures";

vi.mock("@/lib/composer/landing-image-store", () => ({
  onLandingImagesDeleted: vi.fn(),
  sessionObjectUrl: () => null,
  getImageBytes: () => Promise.resolve(undefined),
}));

// A plan card mounts its closed dialog, which needs a theme and a host.
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => "light",
}));

vi.mock("@/hooks/agent/use-agent-plan-query", () => ({
  useAgentPlanQuery: () => ({
    data: undefined,
    isError: false,
    isFetching: false,
  }),
}));

const TILE_INSTANCE_ID = "drawn-units-tile";

let forceOpen: ForceOpen;

function holdForceOpen(next: ForceOpen): void {
  forceOpen = next;
}

// jsdom lays nothing out. A browser makes each child of a flex column a box of
// its own, which is what keeps a canvas note's two spans apart.
beforeEach(() => {
  const browserStyles = document.createElement("style");
  browserStyles.textContent = ".flex-col > span { display: block; }";
  document.head.append(browserStyles);
});

afterEach(() => {
  cleanup();
  document.head.replaceChildren();
});

function draw(body: ReactNode): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatExpansionTestProviders tileInstanceId={TILE_INSTANCE_ID}>
        <TabHostProvider hostId="host-1">
          <TooltipProvider>{body}</TooltipProvider>
        </TabHostProvider>
      </ChatExpansionTestProviders>
    </QueryClientProvider>,
  );
}

function countedRowUnits(
  message: ChatMessageModel,
): ReadonlyArray<ChatFindUnit> {
  const [row] = buildChatFindRows(
    [message],
    TILE_INSTANCE_ID,
    new Set(),
    PLAIN_FIND_RENDERING,
  );
  return row.units;
}

/** The words counted for each unit of `message`, by unit id. */
function countedUnits(message: ChatMessageModel): ReadonlyMap<string, string> {
  return new Map(
    countedRowUnits(message).map((unit) => [unit.unitId, unit.text]),
  );
}

function drawnUnit(unitId: string): HTMLElement {
  const element = queryMountedChatFindUnit(document.body, unitId);
  if (element === null) throw new Error(`no element for ${unitId}`);
  return element;
}

/** Each counted line is drawn, as often as it is counted, in its unit. */
function expectUnit(
  message: ChatMessageModel,
  unitId: string,
  text: string,
): void {
  expect(countedUnits(message).get(unitId)).toBe(text);
  for (const line of text.split("\n")) {
    expect({
      line,
      drawn: drawnTextMatches(drawnUnit(unitId), line, false).length,
    }).toEqual({ line, drawn: findTextMatches(text, line, false).length });
  }
}

function userMessage(fields: Partial<ChatMessageModel>): ChatMessageModel {
  return {
    ...makeMessage(1, "user"),
    content: "why is it red?",
    structuredContent: null,
    ...fields,
  };
}

function drawUser(message: ChatMessageModel): void {
  draw(<UserMessageBody actions={null} message={message} />);
}

const INCIDENT_AT = new Date(2026, 11, 25, 14, 22).getTime();

const REFUSED_LINE =
  "CHECKOUT-43 · Error · Payment was refused https://acme.sentry.io/issues/43";
const TIMED_OUT_LINE =
  "CHECKOUT-44 · Error · Request timed out https://acme.sentry.io/issues/44";
const BATCH_TEXT = `${REFUSED_LINE}\n${TIMED_OUT_LINE}`;

function batchMessage(): ChatMessageModel {
  return userMessage({
    content: BATCH_TEXT,
    structuredContent: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: BATCH_TEXT }],
        },
      ],
    },
    externalMessage: {
      sender: { displayName: null, provider: "sentry" },
      replyable: false,
      late: false,
      event: {
        title: "4 issues",
        url: null,
        reference: null,
        facts: [],
        triggers: [],
        batch: {
          count: 4,
          firstAt: new Date(2026, 11, 25, 9, 10).getTime(),
          lastAt: new Date(2026, 11, 25, 11, 40).getTime(),
        },
      },
    },
  });
}

const PAGE_NOTE: BrowserAnnotationRecord = {
  kind: "browser-annotation",
  annotationId: "page-note",
  tabId: "tab-1",
  sessionId: "session-1",
  origin: "https://example.com",
  pageUrl: "https://example.com/",
  pageTitle: "Example Domain",
  source: {
    kind: "browser",
    tabId: "tab-1",
    sessionId: "session-1",
    origin: "https://example.com",
    pageUrl: "https://example.com/",
    pageTitle: "Example Domain",
  },
  capturedAt: 1,
  comment: "Make the hero pop",
  counts: { elements: 1, regions: 0, strokes: 0 },
  elements: [],
  imageFileName: "page.png",
  imageHash: "hash-page",
  droppedElementCount: 0,
};

const CANVAS_NOTE: BrowserAnnotationRecord = {
  kind: "browser-annotation",
  annotationId: "canvas-note",
  source: {
    kind: "canvas",
    artifactId: "canvas-1",
    boardPath: "boards/cart.html",
    canvasPage: null,
    artifactTitle: "Checkout",
  },
  capturedAt: 1,
  comment: "Tighten the spacing",
  counts: { elements: 1, regions: 0, strokes: 0 },
  elements: [
    {
      selector: "main > button",
      tagName: "button",
      elementId: null,
      classNames: [],
      textPreview: "Pay now",
      ariaRole: "button",
      accessibleName: null,
      boundingBox: {
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        top: 0,
        right: 1,
        bottom: 1,
        left: 0,
      },
      computedStyles: [],
      sourceRange: null,
      tid: null,
      textRange: null,
    },
  ],
  imageFileName: null,
  imageHash: null,
  droppedElementCount: 0,
};

function drawAssistant(message: ChatMessageModel): void {
  draw(
    <>
      <ForceOpenHandle onReady={holdForceOpen} />
      <AssistantMessageBody
        turnId={null}
        segments={message.segments}
        backgroundToolBlockIds={new Set<string>()}
        runState={null}
        messageId={message.id}
        elapsedStartedAt={0}
        turnHasOnlyAutonomousResumeSegments={false}
        autonomousResumeOwed={false}
        foldedBackgroundEvents={undefined}
        showCompletionFooter={false}
        pausedDurationMs={0}
        pausedSinceMs={null}
        completedAt={5_000}
        stopped={null}
        meta={null}
        manualRungAnchorId={null}
        nextStepActions={null}
        forkAction={null}
        interviewDeliveryRetry={null}
        routingSettledNoticeId={null}
      />
    </>,
  );
}

function assistant(segment: MessageSegment): ChatMessageModel {
  return { ...makeMessage(2, "assistant"), segments: [segment] };
}

/** The words counted anywhere under the message's units, drawn or not. */
function drawnInPage(words: string): number {
  return drawnTextMatches(document.body, words, false).length;
}

const STARTED_COMMAND: ToolSegment = {
  ...sendTool("shell-1", ""),
  agentMessageSend: null,
  inputSummary: "deploy watcher",
  inputDetail: { kind: "command", command: "tail -f deploy.log" },
  managedCommand: {
    event: "started",
    commandId: "cmd-1",
    description: "deploy watcher",
    monitoring: true,
    cwd: null,
  },
};

const RESTARTED_COMMAND: ToolSegment = {
  ...STARTED_COMMAND,
  // Its own block: which cards are open outlives a test, by block id.
  id: "shell-2",
  managedCommand: {
    event: "restarted",
    commandId: "cmd-1",
    description: "deploy watcher",
    monitoring: true,
    effectiveCommand: "tail -F deploy.log",
    effectiveCwd: "/work/repo",
    commandChanged: true,
    cwdChanged: false,
    outcome: { state: "running", pid: 4410, startedAtMs: 1 },
  },
};

const COMPACTION: MessageSegment = {
  id: "compaction-1",
  kind: "compaction",
  status: "completed",
  trigger: "manual",
  preTokens: 90_000,
  postTokens: 9_000,
  durationMs: 4_000,
  summary: "We **fixed** the parser",
  notApplied: false,
  error: null,
};

describe("a segment's words, counted and drawn", () => {
  it.each([
    {
      name: "a compaction's summary",
      segment: COMPACTION,
      unitId: chatFindSegmentUnitId("compaction-1"),
      text: "We fixed the parser",
    },
    {
      name: "a started background command",
      segment: STARTED_COMMAND,
      unitId: chatFindBackgroundCommandUnitId("shell-1"),
      text: "tail -f deploy.log",
    },
    {
      name: "a restarted background command",
      segment: RESTARTED_COMMAND,
      unitId: chatFindBackgroundCommandUnitId("shell-2"),
      text: "tail -F deploy.log",
    },
  ])(
    "agree on $name, which a match opens for good",
    ({ segment, unitId, text }) => {
      const message = assistant(segment);
      drawAssistant(message);
      const unit = countedRowUnits(message).find(
        (candidate) => candidate.unitId === unitId,
      );
      if (unit === undefined) throw new Error(`no unit ${unitId}`);
      const force = (open: boolean): void => {
        act(() => {
          for (const key of unit.owningChain) forceOpen(key, open);
        });
      };
      expect(drawnInPage(text)).toBe(0);

      force(true);
      expectUnit(message, unitId, text);

      force(false);
      expect(drawnInPage(text)).toBe(1);
    },
  );

  it.each([
    { name: "a started background command", segment: STARTED_COMMAND },
    { name: "a restarted background command", segment: RESTARTED_COMMAND },
  ])("agree on the name of $name, without the app's words", ({ segment }) => {
    const message = assistant(segment);
    drawAssistant(message);

    const unitId = chatFindSegmentUnitId(segment.id);
    expectUnit(message, unitId, "deploy watcher");
    for (const fixed of ["Monitor", "Restarted"]) {
      expect(drawnTextMatches(drawnUnit(unitId), fixed, false)).toHaveLength(0);
    }
  });

  it("agree on a skill card's name", () => {
    const message = assistant({
      ...sendTool("skill-1", ""),
      agentMessageSend: null,
      skillChange: {
        operation: "create",
        environmentId: "environment-1",
        skillId: "00000000-0000-4000-8000-000000000001",
        name: "release-notes",
        version: "1",
        waiting: false,
      },
    });
    drawAssistant(message);

    const unitId = chatFindSegmentUnitId("skill-1");
    expectUnit(message, unitId, "release-notes");
    for (const fixed of ["skill", "Created"]) {
      expect(drawnTextMatches(drawnUnit(unitId), fixed, false)).toHaveLength(0);
    }
  });

  it("agree on a goal's objective, on one line, and count no other update", () => {
    const update = {
      kind: "monitor",
      title: "Codex goal",
      status: "completed",
      summary: "still running",
      outputFile: null,
      mcp: null,
      managedCommand: null,
      conversationMessage: null,
      live: true,
    } as const;
    const message = assistant({
      id: "resume-1",
      kind: "autonomous_resume",
      triggers: [
        {
          ...update,
          blockId: "goal-turn",
          codexGoal: {
            objective: "Complete migration\nand drop the old table",
          },
        },
        { ...update, blockId: "shell-turn" },
      ],
    });
    drawAssistant(message);

    const unitId = chatFindGoalUnitId("goal-turn");
    const objective = "Complete migration and drop the old table";
    expectUnit(message, unitId, objective);
    expect([...countedUnits(message)]).toEqual([[unitId, objective]]);
    expect(document.body.textContent).toContain("Goal");
    expect(litInUnits("Goal")).toBe(0);
  });

  it("agree on a provider notice's line, not the details it opens", () => {
    const message = assistant({
      id: "notice-1",
      kind: "provider_notice",
      receipt: null,
      status: "completed",
      noticeKind: "model_rerouted",
      tone: "warning",
      title: "Model changed",
      message: "Switched to the safe model.",
      details: [{ label: "Reason", value: "highRiskActivity" }],
      parentId: null,
    });
    drawAssistant(message);
    const unitId = chatFindSegmentUnitId("notice-1");
    fireEvent.click(within(drawnUnit(unitId)).getByRole("button"));
    expect(drawnUnit(unitId).textContent).toContain("highRiskActivity");

    expectUnit(message, unitId, "Model changed · Switched to the safe model.");
    for (const folded of ["Reason", "highRiskActivity"]) {
      expect(drawnTextMatches(drawnUnit(unitId), folded, false)).toHaveLength(
        0,
      );
    }
  });
});

/** How often `words` are lit: find lights only inside a unit's element. */
function litInUnits(words: string): number {
  return Array.from(
    document.querySelectorAll<HTMLElement>("[data-chat-find-unit]"),
  ).reduce(
    (total, unit) => total + drawnTextMatches(unit, words, false).length,
    0,
  );
}

describe("the app's own words", () => {
  it("lights none of them", () => {
    const thought: MessageSegment = {
      id: "thought-1",
      kind: "reasoning",
      markdown: "body",
      isStreaming: false,
      durationMs: 6000,
    };
    const message: ChatMessageModel = {
      ...makeMessage(2, "assistant"),
      segments: [
        thought,
        {
          id: "command-1",
          kind: "command",
          command: "echo hi",
          cwd: null,
          exitCode: 0,
          isStreaming: false,
          endState: null,
          stopped: false,
          progress: null,
          startedAt: 0,
          backgroundTask: null,
          parentId: null,
        },
        { id: "text-1", kind: "text", markdown: "Done.", isStreaming: false },
        { ...thought, id: "thinking-1", isStreaming: true, durationMs: null },
        {
          id: "changes-1",
          kind: "file_change_group",
          files: [],
          artifacts: [],
          checkpointManifest: null,
          hasLaterOverlappingChanges: false,
        },
        {
          ...sendTool("grep-1", ""),
          agentMessageSend: null,
          toolName: "Grep",
          inputSummary: "needle",
          status: "errored",
          error: "boom",
        },
        {
          id: "plan-1",
          kind: "plan",
          planId: "plan-1",
          planStatus: "approved",
          harnessId: "codex",
          source: {
            harnessId: "codex",
            sessionId: null,
            turnId: null,
            kind: "structured",
          },
          title: "Refactor the search index",
          summary: null,
          markdownPreview: "",
          fullContentRef: null,
          steps: [],
          actions: [],
          approvalId: null,
          supersededByPlanId: null,
          isStreaming: false,
          contentIdentity: "identity-1",
        },
        {
          id: "todo-1",
          kind: "todo",
          items: [
            {
              id: "t1",
              status: "completed",
              text: "Wire the adapter",
              priority: null,
              activeForm: null,
            },
          ],
        },
      ],
    };
    drawAssistant(message);
    draw(
      <ChatMessage
        message={{
          ...makeMessage(3, "system"),
          content: "",
          segments: [
            {
              id: "imported-1",
              kind: "imported-chat-marker",
              sourceProvider: "claude",
              importedAt: 1700000000000,
              sourceCwd: "/repo/work",
            },
          ],
        }}
        actions={null}
        backgroundToolBlockIds={new Set<string>()}
        nextStepActions={null}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Thought for 6s, ran 1 command" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Searched 1 place" }));
    // The steps inside the groups are lit, so the words below could be.
    expect(litInUnits("echo hi")).toBe(1);
    expect(litInUnits("needle")).toBe(1);

    for (const words of [
      "ran 1 command",
      "Thought for 6s",
      "Thinking",
      "Changes",
      "Imported from Claude Code",
      "error",
      "Approved",
      "1 of 1 Done",
    ]) {
      // On screen: most are a button's label, which the matcher itself skips.
      expect(document.body.textContent).toContain(words);
      expect({ words, lit: litInUnits(words) }).toEqual({ words, lit: 0 });
    }
  });
});

describe("the words around a message, counted and drawn", () => {
  it("agree on a Slack message's sender, text and omitted files", () => {
    const message = userMessage({
      slackMessage: {
        kind: "slack",
        content: { type: "doc", content: [] },
        author: {
          displayName: "Priya",
          slackUserId: "U1",
          traycerUserId: null,
        },
        ts: "1.000100",
        trigger: "mention",
        followUp: false,
        omitted: [
          { fileName: "trace.log", reason: "unsupported_type" },
          { fileName: "dump.bin", reason: "too_large" },
        ],
      },
    });
    drawUser(message);

    expectUnit(message, chatFindMessageSenderUnitId(message.id), "Priya");
    expectUnit(
      message,
      chatFindMessageContentUnitId(message.id),
      "why is it red?",
    );
    const omitted = chatFindOmittedFilesUnitId(message.id);
    expectUnit(message, omitted, "trace.log, dump.bin");
    expect(
      drawnTextMatches(drawnUnit(omitted), "Not carried", false),
    ).toHaveLength(0);
  });

  it("agree on an external message's sender", () => {
    const message = userMessage({
      externalMessage: {
        sender: {
          displayName: "Ada Lovelace",
          provider: "slack",
          detail: "In this Slack workspace, not a guest.",
        },
        replyable: true,
        late: false,
      },
    });
    drawUser(message);

    expectUnit(
      message,
      chatFindMessageSenderUnitId(message.id),
      "Ada Lovelace",
    );
  });

  it("agree on the merge request a comment in GitLab is on", () => {
    const message = userMessage({
      externalMessage: {
        sender: {
          displayName: "Sam Rivera",
          provider: "gitlab",
          detail: "Guest",
        },
        replyable: true,
        late: false,
        place: {
          id: "42",
          name: "acme/web",
          kind: "project",
          shared: false,
          thread: "!42",
          threadTitle: "!42 Retry safely",
          message: "!42#note_1007",
          asked: true,
          botsInARow: null,
          url: null,
        },
      },
    });
    drawUser(message);

    expectUnit(
      message,
      chatFindMessageSenderUnitId(message.id),
      "Sam Rivera · acme/web !42",
    );
  });

  it.each([
    {
      provider: "sentry",
      facts: ["Issue created", "checkout-web"],
      words: "TypeError in checkout\nIssue created · checkout-web",
    },
    { provider: "github", facts: [], words: "TypeError in checkout" },
  ])("agree on a $provider event card", ({ provider, facts, words }) => {
    const message = userMessage({
      externalMessage: {
        sender: { displayName: "Ada Lovelace", provider },
        replyable: false,
        late: false,
        event: {
          title: "TypeError in checkout",
          url: null,
          reference: null,
          facts,
          triggers: [
            { bindingId: "trigger-1", line: "All checkouts · Issue created" },
          ],
          batch: null,
        },
      },
    });
    draw(
      <ChatTitleKindContext value="bot">
        <UserMessageBody actions={null} message={message} />
      </ChatTitleKindContext>,
    );

    const unitId = chatFindMessageContentUnitId(message.id);
    expect([...countedUnits(message).keys()]).toEqual([unitId]);
    const card = screen.getByTestId("external-event");
    expect(card.textContent).not.toContain("All checkouts");
    expectUnit(message, unitId, words);
    expect(
      drawnTextMatches(document.body, "why is it red?", false),
    ).toHaveLength(0);
  });

  it("agree on an incident's card, whose facts hold its time", () => {
    const message = incidentMessage(1, INCIDENT_AT, INCIDENT);
    drawUser(message);

    expectUnit(
      message,
      chatFindMessageContentUnitId(message.id),
      `${INCIDENT.title}\nIncident triggered · ${courierClockLabel(INCIDENT_AT)} · High · checkout-api`,
    );
  });

  it("agree on the card of an incident resolved since", () => {
    const at = INCIDENT_AT + 60_000;
    const message = incidentMessage(1, INCIDENT_AT, {
      ...INCIDENT,
      state: { resolved: true, at },
    });
    drawUser(message);

    expectUnit(
      message,
      chatFindMessageContentUnitId(message.id),
      `${INCIDENT.title}\nIncident triggered · ${courierClockLabel(INCIDENT_AT)} · Resolved at ${courierClockLabel(at)} · High · checkout-api`,
    );
  });

  it("agree on the card of many incidents", () => {
    const [message] = joinIncidentsAcrossRows(
      ["One", "Two", "Three", "Four", "Five"].map((title, index) =>
        incidentMessage(index, INCIDENT_AT, { ...INCIDENT, title }),
      ),
      () => true,
    );
    drawUser(message);

    const facts = `${courierClockLabel(INCIDENT_AT)} · High · checkout-api`;
    expectUnit(
      message,
      chatFindMessageContentUnitId(message.id),
      `One\n${facts}\nTwo\n${facts}\nThree\n${facts}\n2 more incidents, ${courierClockLabel(INCIDENT_AT)}`,
    );
  });

  it("agree on a past incident the person has the bot try, by its title alone", () => {
    const [incident] = recentIncidents(INCIDENT_AT).events;
    const message = userMessage({
      structuredContent: triedEventContent(
        { ...incident, provider: "pagerduty" },
        "why is it red?",
      ),
    });
    drawUser(message);

    const unitId = chatFindMessageContentUnitId(message.id);
    expect([...countedUnits(message).keys()]).toEqual([unitId]);
    expectUnit(message, unitId, incident.title);
    expect(drawnInPage("Trying a past incident")).toBe(0);
    expect(drawnInPage("why is it red?")).toBe(0);
  });

  it.each([waitedIncidents(INCIDENT_AT), recentIncidents(INCIDENT_AT)])(
    "finds the drawn $kind event in a sourced card",
    (past) => {
      const segment = offerSegment("offer", past);
      setSegmentSource(segment, "record");
      const message = assistant(segment);
      drawAssistant(message);
      for (const { id, title } of past.events)
        expectUnit(
          message,
          pastEventFindUnitId(segmentKey(segment), id),
          title,
        );
    },
  );

  it("agree on the incidents that waited for a computer, by their titles alone", () => {
    const waited = waitedIncidents(INCIDENT_AT);
    const message = assistant(offerSegment("waited-1", waited));
    drawAssistant(message);

    expect(countedUnits(message).size).toBe(waited.events.length);
    for (const { id, title } of waited.events) {
      expectUnit(message, pastEventFindUnitId("waited-1", id), title);
    }
    expect(drawnInPage("Still open")).toBe(0);
  });

  it("agree on the past incidents a bot offers, by their titles alone", () => {
    const past = recentIncidents(INCIDENT_AT);
    const message = assistant(offerSegment("offer-1", past));
    drawAssistant(message);

    expect(countedUnits(message).size).toBe(past.events.length);
    for (const { id, title } of past.events) {
      expectUnit(message, pastEventFindUnitId("offer-1", id), title);
    }
    expect(drawnInPage("payments")).toBe(1);
    expect(drawnInPage("Try this")).toBe(0);
  });

  it("agree on a message about several events, closed and opened", () => {
    const message = batchMessage();
    drawUser(message);

    const sender = chatFindMessageSenderUnitId(message.id);
    const content = chatFindMessageContentUnitId(message.id);
    const line = countedUnits(message).get(sender) ?? "";
    expect(line).toMatch(/^4 issues · /);
    expectUnit(message, sender, line);
    expect(queryMountedChatFindUnit(document.body, content)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^4 issues/ }));

    expectUnit(message, sender, line);
    expectUnit(message, content, BATCH_TEXT);
    // Words that run into the address, words inside it, and words that only
    // meet across the line break.
    for (const [query, matches] of [
      ["refused https://acme", 1],
      ["sentry.io/issues/4", 2],
      ["issues/43CHECKOUT-44", 0],
    ] as const) {
      expect({
        query,
        counted: findTextMatches(BATCH_TEXT, query, false).length,
        drawn: drawnTextMatches(drawnUnit(content), query, false).length,
      }).toEqual({ query, counted: matches, drawn: matches });
    }
  });

  it("opens a message about several events for a word only its text has", () => {
    const message = batchMessage();
    const forceOpen = drawUserWithFind(message);
    const matched = matchedUnits(message, "refused");
    expect(matched.map((unit) => unit.unitId)).toEqual([
      chatFindMessageContentUnitId(message.id),
    ]);

    act(() => forceOpen(matched[0].owningChain));

    expectUnit(message, matched[0].unitId, BATCH_TEXT);
    expect(
      screen
        .getByRole("button", { name: /^4 issues/ })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("agree on the comment of a page note and the words of a canvas note", () => {
    const message = userMessage({
      browserAnnotations: [PAGE_NOTE, CANVAS_NOTE],
    });
    const forceOpen = drawUserWithFind(message);

    const unitId = chatFindAnnotationsUnitId(message.id);
    expect(screen.queryByText("Tighten the spacing")).toBeNull();
    act(() => forceOpen(matchedUnits(message, "spacing")[0].owningChain));

    expectUnit(
      message,
      unitId,
      "Make the hero pop\nTighten the spacing\nPay now",
    );
  });

  it("agree on a canvas note whose words open it in a task, and not on its artifact or warnings", () => {
    const handle = openStoreForTest({
      epicId: "find-task",
      userId: "find-user",
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    const message = userMessage({
      browserAnnotations: [{ ...CANVAS_NOTE, droppedElementCount: 3 }],
    });
    draw(
      <EpicSessionContext value={handle}>
        <UserMessageBody actions={null} message={message} />
      </EpicSessionContext>,
    );

    const unitId = chatFindAnnotationsUnitId(message.id);
    const words = screen.getByRole("button", { name: /^Open in Checkout:/ });
    expect(words.textContent).toContain("Checkout");
    expect(words.textContent).toContain("3 over budget");
    expectUnit(message, unitId, "Tighten the spacing\nPay now");
    for (const fixed of ["Checkout", "over budget"]) {
      expect(drawnTextMatches(drawnUnit(unitId), fixed, false)).toHaveLength(0);
    }
    handle.dispose();
  });

  it("agree on the quotes attached from a pull request, apart from the text", () => {
    const message = userMessage({
      structuredContent: {
        type: "doc",
        content: [
          ...["Lower the\nsun", "Name the petal"].map((said) => ({
            type: "blockquote",
            content: [
              "PR acme/garden#482",
              "comment noor",
              "",
              ...said.split("\n"),
            ].map((text) => ({
              type: "paragraph",
              content: text.length === 0 ? [] : [{ type: "text", text }],
            })),
          })),
          { type: "paragraph", content: [{ type: "text", text: "Do these" }] },
        ],
      },
    });
    const forceOpen = drawUserWithFind(message);

    act(() => forceOpen(matchedUnits(message, "petal")[0].owningChain));

    const unitId = chatFindPrQuotesUnitId(message.id);
    const counted = countedUnits(message).get(unitId) ?? "";
    // The card keeps the quote's lines, so no match spans two.
    expect(findTextMatches(counted, "the sun", false)).toHaveLength(0);
    expectUnit(
      message,
      unitId,
      "Lower the\nsun\nacme/garden#482 · comment noor\nName the petal\nacme/garden#482 · comment noor",
    );
    expectUnit(message, chatFindMessageContentUnitId(message.id), "Do these");
  });

  it("counts and lights neither an absent comment nor what was marked", () => {
    const message = userMessage({
      browserAnnotations: [{ ...PAGE_NOTE, comment: "" }],
    });
    drawUser(message);

    const unitId = chatFindAnnotationsUnitId(message.id);
    expect(countedUnits(message).has(unitId)).toBe(false);
    for (const fixed of ["No comment", "1 element"]) {
      expect(drawnTextMatches(drawnUnit(unitId), fixed, false)).toHaveLength(0);
    }
  });

  // The card draws a comment on one line, so a phrase runs over its line break.
  it("agree on a comment of two lines", () => {
    const message = userMessage({
      browserAnnotations: [{ ...PAGE_NOTE, comment: "make it\npop" }],
    });
    drawUser(message);

    const unitId = chatFindAnnotationsUnitId(message.id);
    const counted = countedUnits(message).get(unitId) ?? "";
    expect(findTextMatches(counted, "it pop", false)).toHaveLength(1);
    expect(drawnTextMatches(drawnUnit(unitId), "it pop", false)).toHaveLength(
      1,
    );
  });

  it("agree on a sent message's mention chips when it has plain text only", () => {
    const message = userMessage({
      content: "open @src/app.tsx now",
      attachments: [],
    });
    drawUser(message);

    expectUnit(
      message,
      chatFindMessageContentUnitId(message.id),
      "open app.tsx now",
    );
  });

  it("agree on the next steps of a bot's message to the person", () => {
    const send = {
      ...sendTool("send-1", "Done."),
      nextSteps: ["Ship it today", "Write the notes"],
    };
    const message: ChatMessageModel = {
      ...makeMessage(2, "assistant"),
      segments: [send],
    };
    drawAssistant(message);

    const unitId = chatFindNextStepsUnitId(send.id);
    expectUnit(message, unitId, "Ship it today\nWrite the notes");
    expect(
      drawnTextMatches(drawnUnit(unitId), "Copy next step", false),
    ).toHaveLength(0);
  });
});

/** Draws the message with the transcript's find, and answers how a match opens it. */
function drawUserWithFind(
  message: ChatMessageModel,
): (keys: ReadonlyArray<ChatCollapsibleKey>) => void {
  let forceOpen = (_keys: ReadonlyArray<ChatCollapsibleKey>): void => {
    throw new Error("The find store is not mounted");
  };
  function FindHandle(): null {
    const setForcedOpen = useSetChatFindForcedOpen();
    useEffect(() => {
      forceOpen = (keys) => {
        for (const key of keys) setForcedOpen(key, true);
      };
    }, [setForcedOpen]);
    return null;
  }
  draw(
    <>
      <FindHandle />
      <UserMessageBody actions={null} message={message} />
    </>,
  );
  return (keys) => forceOpen(keys);
}

function matchedUnits(message: ChatMessageModel, query: string) {
  const [row] = buildChatFindRows(
    [message],
    TILE_INSTANCE_ID,
    new Set(),
    PLAIN_FIND_RENDERING,
  );
  return row.units.filter(
    (unit) => findTextMatches(unit.text, query, false).length > 0,
  );
}
