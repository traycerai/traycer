import { stampOf } from "./request-test-support";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { blockTargets } from "../segment-block-ids";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { locateTranscriptRowOrdinal } from "@traycer/protocol/persistence/chat-transcript/locate-row";
import {
  mountChat,
  scene,
  installOldHistoryEnvironment,
  cleanUpOldHistoryEnvironment,
  settle,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { runningTurn, waitingInterview } from "./windowed-session-fixtures";
import { findAssistantImageResolution } from "@/lib/images/assistant-image-resolution";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  AssistantMarkdownImageNode,
  AssistantMarkdownImageProvider,
} from "@/components/chat/segments/assistant-markdown-image";
import { SubagentConversation } from "@/components/chat/segments/subagent-conversation";
import { ToolSegment } from "@/components/chat/segments/tool-segment";
import { ChatScrollToBlockContext } from "@/components/chat/chat-scroll-to-block";
import { isLocalBlockTarget } from "../segment-block-ids";
import { emptyTranscriptWindow } from "../transcript-window";
import {
  chatTimelineRowKeyForBlock,
  jumpLandingPlace,
} from "@/components/chat/chat-messages-scroll-helpers";
import { queryMountedChatBlock } from "@/components/chat/chat-find-highlighter";
import {
  buildReplyQuoteIndex,
  heldRowOfBlock,
  hostLocatorForJumpTarget,
  landingOfJumpTarget,
  messageIdForBlock,
} from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import { buildChatFindRows } from "@/components/chat/chat-find-projection";
import { PLAIN_FIND_RENDERING } from "@/components/chat/__tests__/chat-find-rendering-fixture";
import { buildChatActivityTimeline } from "@/components/chat/chat-activity-groups";
import { assistantTurnPartIndexes } from "@/components/chat/chat-turn-parts";
import {
  assistantTurnPartCuts,
  assistantTurnPartKey,
  assistantTurnPartIndexOfSegment,
} from "../assistant-turn-parts";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  AgentSender,
  ContentBlock,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";
import type { ImageResolutionEntry } from "@traycer/protocol/persistence/epic/messages";
import type { ImageGenerationResult } from "@traycer/protocol/persistence/epic/content-blocks";
import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { deriveToolInputSummary } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import {
  isTaskTodoToolName,
  parseTaskTodoToolPayloads,
} from "@traycer/protocol/host/agent/gui/task-todo-tools";
import {
  computeStableChatTimelineRows,
  EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
} from "@/components/chat/chat-stable-rows";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";

vi.mock(
  "@/lib/attachments/use-attachment-blob-src",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/lib/attachments/use-attachment-blob-src")
    >()),
    useChatAttachmentBlobSrc: (hash: string) => ({
      status: "ready",
      src: `blob:http://localhost/${hash}`,
      mediaType: "image/png",
    }),
  }),
);

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
};

const BINDING = {
  epicId: "epic-1",
  ownerId: "chat-1",
  ownerKind: "chat" as const,
  viewTabId: "tab-1",
};

const ASSISTANT_SENDER: AgentSender = {
  type: "agent",
  harnessId: "claude",
  agentId: "claude-sonnet-4",
  displayName: "Claude Sonnet 4",
  reply: { expectsReply: false },
  inReplyTo: null,
};

const displayContext: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Claude",
    providerLabel: "Claude Code",
    modelLabel: null,
  }),
  resolveAgentReasoningLabel: () => null,
  resolveAgentServiceTierLabel: () => null,
  contentBlocksPreview: () => "",
};

function toolCallInputFields(toolName: string, input: unknown) {
  return {
    inputSummary: deriveToolInputSummary(toolName, input),
    inputDetail: deriveToolInputDetail(toolName, input),
    taskTodoItems: isTaskTodoToolName(toolName)
      ? parseTaskTodoToolPayloads({ toolName, payloads: [input] })
      : null,
  };
}

function userMessage(messageId: string): Extract<Message, { role: "user" }> {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: "owner-1" },
    message: {
      kind: "user",
      content: CONTENT,
      browserAnnotations: [],
    },
    timestamp: 1000,
    sessionAnchor: null,
  };
}

function assistantMessage(
  turnId: string,
  timestamp: number,
): Extract<Message, { role: "assistant" }> {
  return {
    role: "assistant",
    messageId: turnId,
    sender: ASSISTANT_SENDER,
    blocks: [],
    startedAt: timestamp,
    timestamp,
    turnId,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function textBlock(
  blockId: string,
  timestamp: number,
  text: string,
): Extract<ContentBlock, { type: "text" }> {
  return {
    type: "text",
    blockId,
    status: "completed",
    timestamp,
    text,
    providerNotice: null,
  };
}

function imageResult(
  overrides: Partial<ImageGenerationResult> & {
    readonly attachmentHash: string;
  },
): ImageGenerationResult {
  return {
    mediaType: "image/png",
    byteLength: 128,
    width: null,
    height: null,
    alt: null,
    revisedPrompt: null,
    filePath: null,
    ...overrides,
  };
}

function toolCallWithImages(args: {
  readonly blockId: string;
  readonly timestamp: number;
  readonly imageResults: ReadonlyArray<ImageGenerationResult>;
}): ContentBlock {
  return {
    type: "tool_call",
    blockId: args.blockId,
    toolName: "image_generation",
    ...toolCallInputFields("image_generation", { prompt: "a cat" }),
    error: null,
    agentMessageSend: null,
    managedCommand: null,
    sandbox: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    request: null,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    stopped: false,
    status: "completed",
    timestamp: args.timestamp,
    startedAt: args.timestamp,
    endedAt: args.timestamp,
    imageResults: [...args.imageResults],
  };
}

function resolvedEntry(
  source: string,
  attachmentHash: string,
  overrides: Partial<Extract<ImageResolutionEntry, { state: "resolved" }>>,
): Extract<ImageResolutionEntry, { state: "resolved" }> {
  return {
    source,
    canonicalSource: source,
    width: null,
    height: null,
    state: "resolved",
    attachmentHash,
    mediaType: "image/png",
    ...overrides,
  };
}

function consentEntry(source: string): ImageResolutionEntry {
  return {
    source,
    canonicalSource: source,
    width: null,
    height: null,
    state: "consent-required",
    attachmentHash: null,
    mediaType: null,
  };
}

const CANONICAL_INPUT: RenderedMessagesInput = {
  messages: [],
  events: [],
  rowContext: {},
  pendingUserMessages: [],
  withdrawnMessageId: null,
  liveAssistantMessage: null,
  activeTurn: null,
  runStatus: "idle",
  setupCardWindows: [],
  ...BINDING,
};

function renderRenderedMessages(patch: Partial<RenderedMessagesInput>) {
  let current: RenderedMessagesInput = { ...CANONICAL_INPUT, ...patch };
  const hook = renderHook(
    ({ value }: { value: RenderedMessagesInput }) =>
      useRenderedMessages(value, displayContext),
    { initialProps: { value: current } },
  );
  return {
    result: hook.result,
    patch(next: Partial<RenderedMessagesInput>): void {
      current = { ...current, ...next };
      hook.rerender({ value: current });
    },
  };
}

function textSegmentContext(
  segments: ReadonlyArray<MessageSegment>,
): NonNullable<
  Extract<MessageSegment, { kind: "text" }>["assistantImageContext"]
> | null {
  const text = segments.find(
    (segment): segment is Extract<MessageSegment, { kind: "text" }> =>
      segment.kind === "text",
  );
  return text?.assistantImageContext ?? null;
}

function textSegmentContexts(
  segments: ReadonlyArray<MessageSegment>,
): ReadonlyArray<
  NonNullable<
    Extract<MessageSegment, { kind: "text" }>["assistantImageContext"]
  >
> {
  return segments.flatMap((segment) =>
    segment.kind === "text" && segment.assistantImageContext !== undefined
      ? [segment.assistantImageContext]
      : [],
  );
}

describe("useRenderedMessages assistant image echo dedup", () => {
  describe.each(["focused", "detailed"] as const)(
    "%s record owners",
    (recordView) => {
      const picture = toolCallWithImages({
        blockId: "img",
        timestamp: 101,
        imageResults: [imageResult({ attachmentHash: "ha" })],
      });
      const record = (messageId: string, blocks: ContentBlock[]): Message => ({
        ...assistantMessage("t", 100),
        messageId,
        blocks,
      });
      const partsOf = (segments: readonly MessageSegment[]) => {
        const timeline = buildChatActivityTimeline(segments, {
          turnState: "complete",
          promotedToolBlockIds: new Set(),
          hideReasoning: false,
        });
        const cuts = assistantTurnPartCuts(segments);
        const parts = assistantTurnPartIndexes(timeline, cuts);
        return {
          parts,
          keys: parts.map((index) =>
            assistantTurnPartKey("assistant:t", cuts, index),
          ),
        };
      };
      function link(messages: readonly ChatMessage[], blockId: string) {
        const input = {
          target: { kind: "block" as const, messageId: "b", blockId },
          messages,
          transcriptWindow: Object.assign(emptyTranscriptWindow(), {
            turns: {},
          }),
          pendingInterviewBlockId: null,
          locateGivenUp: false,
        };
        return {
          locator: hostLocatorForJumpTarget(input),
          landing: landingOfJumpTarget({
            ...input,
            located: { status: "waiting" },
          }),
          missing: landingOfJumpTarget({
            ...input,
            located: { status: "missing", cause: "absent" },
          }),
        };
      }
      it("asks for an unloaded named record before using another record's picture", () => {
        const { result } = renderRenderedMessages({
          recordView,
          messages: [record("a", [picture])],
        });
        const jump = link(result.current, "img");
        expect(jump.locator).toEqual({ kind: "message", messageId: "b" });
        expect(jump.landing).toBeNull();
        expect(jump.missing).toEqual({
          rowId: "assistant:t",
          blockId: 'image:["a","img"]',
        });
      });
      it("keeps the addressed read tool through the part lookup", () => {
        const read = toolCallWithImages({
          blockId: "read",
          timestamp: 110,
          imageResults: [],
        });
        if (read.type !== "tool_call") throw new Error("expected tool");
        const tool = { ...read, toolName: "read_file" };
        const { result } = renderRenderedMessages({
          recordView,
          messages: [
            record("a", [tool]),
            record("b", [
              textBlock("middle", 112, "next"),
              { ...tool, timestamp: 113 },
            ]),
          ],
        });
        const { landing } = link(result.current, "read");
        if (!landing?.blockId) throw new Error("missing tool");
        expect(
          assistantTurnPartIndexOfSegment(
            result.current[0].segments,
            landing.blockId,
          ),
        ).toBe(1);
      });
      const steer: ContentBlock = {
        type: "steer",
        blockId: "steer",
        status: "completed",
        timestamp: 103,
        queueItemId: "queue",
        messageId: "prompt",
        mode: "safe_point",
        sender: null,
        content: CONTENT,
      };

      const workerBlock = (
        blockId: string,
        id: string,
        timestamp: number,
      ): ContentBlock => ({
        type: "subagent",
        agentType: null,
        blockId,
        name: id,
        task: "task",
        progressUpdates: [],
        result: null,
        status: "completed",
        timestamp,
        startedAt: 100,
        spawnToolCallId: null,
        stopped: false,
        workflowMeta: null,
      });
      const answer = (
        id: string,
        parentBlockId: string,
        timestamp: number,
      ): ContentBlock => ({
        ...textBlock("p", timestamp, "answer " + id),
        parentBlockId,
      });
      it.each([false, true])(
        "keeps each worker's answer and local navigation target (steer %s)",
        (split) => {
          const messages = ["a", "b"].map((id, i) =>
            record(id, [
              ...(split && i === 1 ? [steer] : []),
              workerBlock("agent-1", id, 101 + i * 10),
              answer(id, "agent-1", 102 + i * 10),
            ]),
          );
          const { result } = renderRenderedMessages({ recordView, messages });
          const { landing } = link(result.current, "p");
          if (!landing?.blockId) throw new Error("missing child");
          const workers = result.current.flatMap((row) =>
            row.segments.filter((segment) => segment.kind === "subagent"),
          );
          expect(workers).toMatchObject([
            { children: [{ markdown: "answer a" }] },
            { children: [{ markdown: "answer b" }] },
          ]);
          const view = render(
            <QueryClientProvider client={new QueryClient()}>
              {workers.map((worker) => (
                <SubagentConversation
                  key={worker.sourceMessageId}
                  entries={worker.children}
                  isStreaming={false}
                />
              ))}
            </QueryClientProvider>,
          );
          expect(
            queryMountedChatBlock(view.container, landing.blockId)?.textContent,
          ).toContain("answer b");
        },
      );

      it("homes a continuation after a steer under the sole worker", () => {
        const { result } = renderRenderedMessages({
          recordView,
          messages: [
            record("a", [workerBlock("agent-1", "a", 101)]),
            record("b", [steer, answer("b", "agent-1", 110)]),
          ],
        });
        expect(result.current[0].segments).toMatchObject([
          {
            sourceMessageId: "a",
            children: [{ sourceMessageId: "b", markdown: "answer b" }],
          },
        ]);
      });
      function call(
        blockId: string,
        toolName: string,
      ): Extract<ContentBlock, { type: "tool_call" }> {
        if (picture.type !== "tool_call") throw new Error("expected tool");
        return { ...picture, blockId, toolName, imageResults: [] };
      }
      it("keeps the spawn address on the worker and the question call on its answer", () => {
        const worker = workerBlock("worker", "child", 102);
        if (worker.type !== "subagent") throw new Error("expected worker");
        const { result } = renderRenderedMessages({
          recordView,
          messages: [
            record("b", [
              call("spawn", "Task"),
              { ...worker, spawnToolCallId: "spawn" },
              call("ask", "AskUserQuestion"),
              {
                ...waitingInterview,
                blockId: "ask:interview",
                status: "completed",
                outcome: "answered",
                timestamp: 104,
              },
            ]),
          ],
        });
        const { segments } = result.current[0];
        const addresses = (kind: MessageSegment["kind"]) =>
          segments.filter((s) => s.kind === kind).flatMap(blockTargets);
        expect(addresses("subagent")).toContain('part:["b","tool","spawn"]');
        expect(addresses("interview")).toContain('part:["b","tool","ask"]');
      });
      it("lands both edit addresses on the one permission request", () => {
        const files: ContentBlock[] = ["a", "b"].map((path, i) => ({
          type: "file_change",
          blockId: "edit:file-change:" + path,
          filePath: path,
          operation: "edit",
          diffSource: "snapshot",
          beforeHash: "a".repeat(64),
          afterHash: "b".repeat(64),
          additions: 1,
          deletions: 1,
          reason: "snapshot",
          request: i === 0 ? stampOf("req", null, null) : null,
          status: "completed",
          timestamp: 105 + i,
        }));
        const { result } = renderRenderedMessages({
          recordView,
          messages: [record("b", files)],
        });
        const edits = result.current[0].segments.filter(
          (s) => s.kind === "file_change",
        );
        expect(edits).toHaveLength(1);
        const secondary = 'part:["b","file_change","edit:file-change:b"]';
        expect(blockTargets(edits[0])).toContain(secondary);
        expect(
          link(result.current, "edit:file-change:b").landing?.blockId,
        ).toBe(secondary);
      });
      describe("mounted blocks", () => {
        beforeEach(installOldHistoryEnvironment);
        afterEach(() => {
          cleanup();
          cleanUpOldHistoryEnvironment();
          vi.restoreAllMocks();
        });
        if (recordView === "detailed") {
          it("keeps only the expanded worker open when a sibling enters and leaves the window", async () => {
            const records = ["Alpha", "Bravo"].map((id, i) => {
              const at = 100 + i * 10;
              return {
                ...assistantMessage(id, at),
                blocks: [
                  workerBlock("repeat", id, at),
                  answer(id, "repeat", at + 1),
                ],
              };
            });
            const rows = (messages: Message[]) =>
              renderRenderedMessages({ recordView, messages }).result.current;
            const first = rows(records.slice(0, 1));
            const both = rows(records);
            const second = rows(records.slice(1));
            const chat = mountChat(
              { ...scene(null, first), courierSkin: false },
              "agent",
            );
            const advance = async () => {
              await settle();
              await act(async () => advanceLegendListTime(300));
              await settle();
            };
            await advance();
            const toggle = (name: string) =>
              Array.from(
                document.querySelectorAll<HTMLElement>("[aria-expanded]"),
              ).find((el) => el.textContent.includes(name));
            const alpha = toggle("Alpha");
            if (!alpha) throw new Error("Missing Alpha");
            fireEvent.click(alpha);
            await advance();
            expect(document.body.textContent).toContain("answer Alpha");
            chat.update({ messages: both });
            await advance();
            expect(toggle("Alpha")?.getAttribute("aria-expanded")).toBe("true");
            expect(document.body.textContent).toContain("answer Alpha");
            expect(toggle("Bravo")?.getAttribute("aria-expanded")).toBe(
              "false",
            );
            chat.update({ messages: second });
            await advance();
            expect(toggle("Bravo")?.getAttribute("aria-expanded")).toBe(
              "false",
            );
            expect(document.body.textContent).not.toContain("answer Bravo");
            chat.update({ messages: first });
            await advance();
            expect(toggle("Alpha")?.getAttribute("aria-expanded")).toBe("true");
            fireEvent.click(toggle("Alpha") ?? alpha);
          });
        }

        it("highlights the reply alone when it also draws a connector caption", async () => {
          const id = "traycer_reply:00000000-0000-4000-8000-000000000002";
          const source = record("b", [
            {
              ...call(id, "traycer_reply"),
              agentMessageSend: {
                receiverAgentId: COURIER_PERSON_RECIPIENT,
                message: "Sentry triage was deleted.",
                responseId: null,
                expectReply: false,
              },
              connectorLine: {
                kind: "receiver",
                provider: "sentry",
                receiver: null,
              },
            },
          ]);
          const { result } = renderRenderedMessages({
            recordView,
            messages: [source],
          });
          const chat = mountChat(
            {
              ...scene(null, result.current),
              courierSkin: recordView === "focused",
            },
            "agent",
          );
          await settle();
          const { landing } = link(result.current, id);
          if (!landing?.blockId) throw new Error("missing reply");
          chat.update({
            scrollRequest: {
              kind: "message",
              messageId: landing.rowId,
              blockId: landing.blockId,
              requestId: 7,
            },
          });
          await settle();
          await act(async () => advanceLegendListTime(300));
          await settle();
          expect(document.body.textContent).toContain("Old bot");
          const highlighted = document.querySelectorAll(
            "[data-navigation-highlighted=true]",
          );
          expect(highlighted).toHaveLength(1);
          expect(highlighted[0].textContent).toContain(
            "Sentry triage was deleted.",
          );
        });
        it("finds the send by its stored tool address even as a text bubble", async () => {
          const messages = ["a", "b"].map((id) =>
            record(id, [
              {
                ...call("send", "mcp__traycer_a2a__traycer_send_message"),
                agentMessageSend: {
                  receiverAgentId: COURIER_PERSON_RECIPIENT,
                  message: "sent by " + id,
                  responseId: "response-" + id,
                  expectReply: false,
                },
              },
            ]),
          );
          const { result } = renderRenderedMessages({ recordView, messages });
          mountChat(
            {
              ...scene(null, result.current),
              courierSkin: recordView === "focused",
            },
            "agent",
          );
          await settle();
          await act(async () => advanceLegendListTime(500));
          await settle();
          const landing = landingOfJumpTarget({
            messages: result.current,
            transcriptWindow: Object.assign(emptyTranscriptWindow(), {
              turns: {},
            }),
            target: {
              kind: "person-reply",
              messageId: "a",
              snippet: "sent by a",
              at: 0,
            },
            located: { status: "waiting" },
            locateGivenUp: false,
          });
          if (!landing?.blockId) throw new Error("missing send");
          expect(landing.blockId).toBe('part:["a","tool","send"]');
          const bubble = queryMountedChatBlock(document, landing.blockId);
          expect(bubble).not.toBeNull();
          if (recordView === "focused")
            expect(bubble?.textContent).toContain("sent by a");
        });
        it.each(["worker", "img"])(
          "keeps the picture link when the worker id is %s",
          async (id) => {
            const source = "/workspace/chart.png";
            const hash = "a".repeat(64);
            const { result } = renderRenderedMessages({
              recordView,
              messages: [
                {
                  ...assistantMessage("t", 100),
                  messageId: "a",
                  blocks: [
                    toolCallWithImages({
                      blockId: "img",
                      timestamp: 101,
                      imageResults: [imageResult({ attachmentHash: hash })],
                    }),
                    textBlock("text", 102, "![chart](" + source + ")"),
                  ],
                  imageResolutions: [resolvedEntry(source, hash, {})],
                },
                record("b", [workerBlock(id, "b", 110), answer("b", id, 113)]),
              ],
            });
            const segments = result.current[0].segments;
            const target =
              textSegmentContext(segments)?.deduplicatedTargetsBySource.get(
                source,
              );
            if (!target) throw new Error("missing target");
            mountChat(
              { ...scene(null, result.current), courierSkin: false },
              "agent",
            );
            await settle();
            await act(async () => advanceLegendListTime(500));
            await settle();
            expect(
              Array.from(
                document.querySelectorAll<HTMLElement>(
                  "[data-image-generation-card]",
                ),
                (e) => e.dataset.imageGenerationCard,
              ),
            ).toContain(target.toolBlockId);
            expect(
              heldRowOfBlock(
                result.current,
                target.toolBlockId,
                Object.assign(emptyTranscriptWindow(), { turns: {} }),
              ),
            ).toBe("assistant:t");
            expect(segments[0].kind).toBe("tool");
          },
        );
      });
      it("follows the host locator when a named picture moves to another turn", () => {
        const current = [
          record("a", [textBlock("x", 101, "moved")]),
          {
            ...assistantMessage("second", 200),
            messageId: "b",
            blocks: [picture],
          },
        ];
        const rows = projectTranscriptRows({
          messages: current,
          activeTurnId: null,
          chatId: "chat-1",
          events: [],
        });
        const messages = renderRenderedMessages({
          recordView,
          messages: current,
        }).result.current;
        const input = {
          target: { kind: "block" as const, messageId: "a", blockId: "img" },
          messages,
          transcriptWindow: Object.assign(emptyTranscriptWindow(), {
            turns: {},
            rowCount: rows.length,
            skeleton: rows,
            skeletonComplete: true,
          }),
          pendingInterviewBlockId: null,
          locateGivenUp: false,
        };
        const locator = hostLocatorForJumpTarget(input);
        if (!locator) throw new Error("missing locator");
        expect(locator).toEqual({ kind: "block", blockId: "img" });
        const ordinal = locateTranscriptRowOrdinal(
          { rows, messages: current },
          locator,
        );
        if (ordinal === null) throw new Error("missing host answer");
        expect(ordinal).toBe(1);
        const rowId = rows[ordinal].rowId;
        const located = {
          status: "found" as const,
          ordinal,
          row: recordView === "detailed" ? null : { rowId, blockId: "img" },
        };
        expect(landingOfJumpTarget({ ...input, located })).toEqual({
          rowId,
          blockId: 'image:["b","img"]',
        });
      });
      it("waits for the host to choose between two loaded copies of an external block", () => {
        const messages = renderRenderedMessages({
          recordView,
          messages: [
            record("a", [picture]),
            {
              ...assistantMessage("other", 200),
              messageId: "b",
              blocks: [picture],
            },
          ],
        }).result.current;
        const input = {
          target: { kind: "block" as const, blockId: "img" },
          messages,
          transcriptWindow: Object.assign(emptyTranscriptWindow(), {
            turns: {},
          }),
          pendingInterviewBlockId: null,
          locateGivenUp: false,
        };
        expect(hostLocatorForJumpTarget(input)).toEqual(input.target);
        expect(
          landingOfJumpTarget({ ...input, located: { status: "waiting" } }),
        ).toBeNull();
        const rowId = "assistant:other";
        expect(
          landingOfJumpTarget({
            ...input,
            located: {
              status: "found",
              ordinal: 1,
              row: { rowId, blockId: "img" },
            },
          }),
        ).toEqual({ rowId, blockId: 'image:["b","img"]' });
      });
      it("does not hide a tool in another record as a worker spawn", () => {
        const worker = workerBlock("worker", "worker", 110);
        if (worker.type !== "subagent") throw new Error("expected worker");
        const { result } = renderRenderedMessages({
          recordView,
          messages: [
            record("a", [picture]),
            record("b", [{ ...worker, spawnToolCallId: "img" }]),
          ],
        });
        expect(result.current[0].segments).toMatchObject([
          { kind: "tool", sourceMessageId: "a" },
          { kind: "subagent", sourceMessageId: "b" },
        ]);
      });
      it("stamps only the last record's error for recovery across a steer", () => {
        const error: ContentBlock = {
          type: "error",
          blockId: "fault",
          message: "failed",
          code: null,
          recoverable: true,
          failure: null,
          status: "completed",
          timestamp: 101,
        };
        const { result } = renderRenderedMessages({
          recordView,
          messages: [
            record("a", [error]),
            record("b", [steer, { ...error, timestamp: 110 }]),
          ],
        });
        expect(
          result.current.flatMap((row) =>
            row.manualRungAnchorId ? [row.manualRungAnchorId] : [],
          ),
        ).toEqual(['part:["b","error","fault"]']);
      });
      it("cuts at the text of b even when a has a tool with its id", () => {
        const { result } = renderRenderedMessages({
          recordView,
          messages: [
            record("a", [picture]),
            record("b", [textBlock("img", 107, "Later text")]),
          ],
        });
        const { segments } = result.current[0];
        expect(partsOf(segments).parts).toEqual([0, 1]);
        expect(segments.map((s) => s.sourceMessageId)).toEqual(["a", "b"]);
        expect(
          assistantTurnPartIndexOfSegment(segments, 'image:["a","img"]'),
        ).toBe(0);
      });
      it("names the parts of a turn as the cloud's copy of it does", () => {
        const messages = [
          record("a", [textBlock("one", 101, "One"), picture]),
          record("b", [textBlock("two", 103, "Two")]),
        ];
        const keysIn = (view: typeof recordView | undefined) =>
          partsOf(
            renderRenderedMessages({ recordView: view, messages }).result
              .current[0].segments,
          ).keys;
        expect(keysIn(recordView)).toEqual([
          "assistant:t",
          "assistant:t",
          "assistant:t#two",
        ]);
        expect(keysIn(undefined)).toEqual(keysIn(recordView));
      });
      it("names the two x parts independently even for shared block objects", () => {
        const blocks = [picture, textBlock("x", 102, "Echo")];
        const { result } = renderRenderedMessages({
          recordView,
          messages: [record("a", blocks), record("b", blocks)],
        });
        const { segments } = result.current[0];
        const { parts, keys } = partsOf(segments);
        expect(parts).toEqual([0, 1, 1, 2]);
        expect(new Set(keys).size).toBe(3);
        const marks = buildChatFindRows(result.current, "tile", new Set(), {
          ...PLAIN_FIND_RENDERING,
          splitLongTurns: true,
        })[0].units.filter((unit) => unit.text === "Echo");
        expect(marks.map((mark) => mark.rowKey)).toEqual([keys[1], keys[3]]);
        expect(marks[0].unitId).not.toBe(marks[1].unitId);
        expect(segments.map((s) => s.sourceMessageId)).toEqual([
          "a",
          "a",
          "b",
          "b",
        ]);
      });
      it("follows a moved picture across a steer in its own turn", () => {
        const { result } = renderRenderedMessages({
          recordView,
          messages: [
            { ...assistantMessage("previous", 50), blocks: [picture] },
            record("a", [textBlock("old", 101, "A")]),
            record("b", [steer, picture]),
          ],
        });
        const input = {
          target: { kind: "block" as const, blockId: "img", messageId: "a" },
          messages: result.current,
          transcriptWindow: Object.assign(emptyTranscriptWindow(), {
            turns: {},
          }),
          pendingInterviewBlockId: null,
        };
        expect(
          landingOfJumpTarget({
            ...input,
            locateGivenUp: true,
            located: {
              status: "found",
              ordinal: 1,
              row: { rowId: "assistant:t:part:0", blockId: null },
            },
          }),
        ).toEqual({
          rowId: "assistant:t:part:1",
          blockId: 'image:["b","img"]',
        });
        expect(hostLocatorForJumpTarget(input)).toBeNull();
      });
    },
  );
  it.each(["focused", "detailed"] as const)(
    "keeps the original image block address through a %s jump and save",
    (recordView) => {
      const m = {
        ...assistantMessage("t", 100),
        messageId: "m",
        blocks: [
          textBlock("s1", 101, "first"),
          textBlock("s2", 102, "second"),
          toolCallWithImages({
            blockId: "img",
            timestamp: 103,
            imageResults: [imageResult({ attachmentHash: "ha" })],
          }),
        ],
      };
      const messages = renderRenderedMessages({ recordView, messages: [m] })
        .result.current;
      const rowId = "assistant:t";
      const blockId = "img";
      const target = { kind: "block" as const, blockId };
      expect(messageIdForBlock(messages, blockId)).toBe(rowId);
      expect(heldRowOfBlock(messages, blockId, null)).toBe(rowId);
      const input = {
        target,
        messages,
        transcriptWindow: null,
        locateGivenUp: true,
      };
      expect(
        landingOfJumpTarget({
          ...input,
          located: { status: "missing", cause: "absent" },
        }),
      ).toEqual({ rowId, blockId });
      expect(
        landingOfJumpTarget({
          ...input,
          located: { status: "found", ordinal: 0, row: { rowId, blockId } },
        }),
      ).toEqual({ rowId, blockId });
      const key = chatTimelineRowKeyForBlock(messages, rowId, blockId, true);
      expect(key).toBe("assistant:t#s2");
      expect(jumpLandingPlace(rowId, key)).toMatchObject({
        anchorRowKey: rowId,
        anchorMessageId: "assistant:t#s2",
      });
      expect(buildReplyQuoteIndex(messages, null).blockIds).toEqual(
        new Set(["s1", "s2", "img"]),
      );
      expect(
        hostLocatorForJumpTarget({
          target,
          messages: [],
          transcriptWindow: emptyTranscriptWindow(),
          pendingInterviewBlockId: null,
        }),
      ).toEqual(target);
      expect(m.blocks[2].blockId).toBe("img");
    },
  );

  it.each([
    ["focused", false, "hb"],
    ["focused", true, "hb"],
    ["detailed", false, "hb"],
    ["detailed", true, "hb"],
    ["detailed", false, "ha"],
  ] as const)(
    "links each %s echo to its own card (steer %s, second hash %s)",
    (recordView, split, secondHash) => {
      const source = "/workspace/chart.png";
      const chart = (
        messageId: string,
        hash: string,
        prefix: ContentBlock[],
      ): Message => ({
        ...assistantMessage("charts", 100),
        messageId,
        blocks: [
          ...prefix,
          toolCallWithImages({
            blockId: "img",
            timestamp: 101,
            imageResults: [imageResult({ attachmentHash: hash })],
          }),
          textBlock("text", 102, `![chart](${source})`),
        ],
        imageResolutions: [resolvedEntry(source, hash, {})],
      });
      const steer: ContentBlock = {
        type: "steer",
        blockId: "steer",
        status: "completed",
        timestamp: 103,
        queueItemId: "queue",
        messageId: "prompt",
        mode: "safe_point",
        sender: null,
        content: CONTENT,
      };
      const { result } = renderRenderedMessages({
        recordView,
        messages: [
          chart("a", "ha", []),
          chart("b", secondHash, split ? [steer] : []),
        ],
      });
      const rows = result.current;
      const targets = textSegmentContexts(
        rows.flatMap((row) => row.segments),
      ).map((context) => context.deduplicatedTargetsBySource.get(source));
      const expected = ["a", "b"].map((owner, index) => ({
        toolBlockId: `image:["${owner}","img"]`,
        rowId: split ? `assistant:charts:part:${index}` : "assistant:charts",
      }));
      expect(targets).toEqual(expected);
      const link = { kind: "block" as const, blockId: "img", messageId: "b" };
      expect(
        landingOfJumpTarget({
          target: link,
          messages: rows,
          transcriptWindow: null,
          locateGivenUp: true,
          located: { status: "missing", cause: "absent" },
        }),
      ).toEqual({ rowId: expected[1].rowId, blockId: expected[1].toolBlockId });
      expect(messageIdForBlock(rows, "img")).toBe(expected[0].rowId);
      expect(
        hostLocatorForJumpTarget({
          target: link,
          messages: [],
          transcriptWindow: emptyTranscriptWindow(),
          pendingInterviewBlockId: null,
        }),
      ).toEqual({ kind: "message", messageId: "b" });

      const transcriptWindow = Object.assign(emptyTranscriptWindow(), {
        turns: {},
      });
      const blockId = expected[1].toolBlockId;
      expect(isLocalBlockTarget(transcriptWindow, blockId)).toBe(true);
      expect(isLocalBlockTarget(emptyTranscriptWindow(), blockId)).toBe(false);
      expect(
        hostLocatorForJumpTarget({
          target: { kind: "block", blockId },
          messages: [],
          transcriptWindow,
          pendingInterviewBlockId: null,
        }),
      ).toBeNull();
      if (split) {
        expect(
          landingOfJumpTarget({
            target: { kind: "block", blockId: "img" },
            messages: rows,
            transcriptWindow: null,
            locateGivenUp: false,
            located: {
              status: "found",
              ordinal: 2,
              row: { rowId: expected[1].rowId, blockId: "img" },
            },
          }),
        ).toEqual({ rowId: expected[1].rowId, blockId });
      }
      const jump = vi.fn();
      const client = new QueryClient();
      const transcript = (mounted: boolean) => (
        <QueryClientProvider client={client}>
          <ChatScrollToBlockContext.Provider value={jump}>
            {rows.map((row) => (
              <div key={row.id} data-message-id={row.id}>
                {row.segments.map((segment) => {
                  if (segment.kind === "tool" && mounted)
                    return (
                      <div
                        key={segment.imageCardId ?? segment.id}
                        data-block-id={segment.id}
                      >
                        <ToolSegment
                          {...segment}
                          skillChange={segment.skillChange ?? null}
                          variant="card"
                          headerFindUnitId={null}
                        />
                      </div>
                    );
                  if (segment.kind !== "text" || !segment.assistantImageContext)
                    return null;
                  return (
                    <AssistantMarkdownImageProvider
                      key={
                        segment.assistantImageContext.resolutions[0].messageId
                      }
                      context={segment.assistantImageContext}
                    >
                      <AssistantMarkdownImageNode src={source} alt="chart" />
                    </AssistantMarkdownImageProvider>
                  );
                })}
              </div>
            ))}
          </ChatScrollToBlockContext.Provider>
        </QueryClientProvider>
      );
      const view = render(transcript(true));
      expect(
        Array.from(
          view.container.querySelectorAll("img"),
          (image) => image.src,
        ),
      ).toEqual([
        "blob:http://localhost/ha",
        `blob:http://localhost/${secondHash}`,
      ]);
      const cards = view.container.querySelectorAll<HTMLElement>(
        "[data-image-generation-card]",
      );
      const chips = view.getAllByRole("button", { name: "chart" });
      expect(chips).toHaveLength(2);
      expect(queryMountedChatBlock(view.container, "img")).toBe(
        cards[0].parentElement,
      );
      for (const [index, target] of expected.entries())
        expect(queryMountedChatBlock(view.container, target.toolBlockId)).toBe(
          cards[index],
        );
      for (const [index, chip] of chips.entries()) {
        cards[index].scrollIntoView = vi.fn();
        fireEvent.click(chip);
        expect(document.activeElement).toBe(cards[index]);
      }
      expect(jump).not.toHaveBeenCalled();
      view.rerender(transcript(false));
      for (const [index, chip] of chips.entries()) {
        fireEvent.click(chip);
        const { toolBlockId, rowId } = expected[index];
        expect(jump).toHaveBeenNthCalledWith(index + 1, toolBlockId, "tool");
        expect(messageIdForBlock(rows, toolBlockId)).toBe(rowId);
        expect(
          assistantTurnPartIndexOfSegment(
            rows[split ? index * 2 : 0].segments,
            toolBlockId,
          ),
        ).toBe(split ? 0 : index);
      }
      view.unmount();
      client.clear();
    },
  );

  it("projects source -> {toolBlockId,rowId} when resolution hash matches imageResults", () => {
    const source = "/generated/cat.png";
    const hash = "hash-cat-1";
    const assistant: Message = {
      ...assistantMessage("turn-img-hash", 2000),
      blocks: [
        toolCallWithImages({
          blockId: "tool-img-1",
          timestamp: 2001,
          imageResults: [imageResult({ attachmentHash: hash, filePath: null })],
        }),
        textBlock("text-1", 2002, `![cat](${source})`),
      ],
      imageResolutions: [resolvedEntry(source, hash, {})],
    };

    const { result } = renderRenderedMessages({ messages: [assistant] });
    const context = textSegmentContext(result.current[0]?.segments ?? []);
    expect(context).not.toBeNull();
    expect(context?.deduplicatedTargetsBySource.get(source)).toEqual({
      toolBlockId: "tool-img-1",
      rowId: "assistant:turn-img-hash",
    });
  });

  it("deduplicates an image generation owned by a subagent", () => {
    const source = "/generated/subagent-cat.png";
    const hash = "hash-subagent-cat";
    const parentedTool = {
      ...toolCallWithImages({
        blockId: "tool-img-subagent",
        timestamp: 2001,
        imageResults: [imageResult({ attachmentHash: hash })],
      }),
      parentBlockId: "agent-1",
    } satisfies ContentBlock;
    const assistant: Message = {
      ...assistantMessage("turn-img-subagent", 2000),
      blocks: [parentedTool, textBlock("text-1", 2002, `![cat](${source})`)],
      imageResolutions: [resolvedEntry(source, hash, {})],
    };

    const { result } = renderRenderedMessages({ messages: [assistant] });
    const context = textSegmentContext(result.current[0]?.segments ?? []);
    expect(context?.deduplicatedTargetsBySource.get(source)).toEqual({
      toolBlockId: "tool-img-subagent",
      rowId: "assistant:turn-img-subagent",
    });
  });

  it("does not deduplicate matching paths when the resolved hashes differ", () => {
    const authored = "./relative-cat.png";
    const canonical = "/abs/generated/cat.png";
    const assistant: Message = {
      ...assistantMessage("turn-img-source", 2000),
      blocks: [
        toolCallWithImages({
          blockId: "tool-img-1",
          timestamp: 2001,
          imageResults: [
            imageResult({
              attachmentHash: "tool-hash",
              filePath: canonical,
            }),
          ],
        }),
        textBlock("text-1", 2002, `![cat](${authored})`),
      ],
      imageResolutions: [
        resolvedEntry(authored, "prose-hash", {
          canonicalSource: canonical,
        }),
      ],
    };

    const { result } = renderRenderedMessages({ messages: [assistant] });
    const context = textSegmentContext(result.current[0]?.segments ?? []);
    expect(context).not.toBeNull();
    expect(context?.deduplicatedTargetsBySource.has(authored)).toBe(false);
    expect(context?.deduplicatedTargetsBySource.has(canonical)).toBe(false);
  });

  it("keeps pending prose images until the resolution record commits, then collapses", () => {
    const source = "/generated/pending.png";
    const hash = "hash-pending-1";
    const tool = toolCallWithImages({
      blockId: "tool-img-1",
      timestamp: 2001,
      imageResults: [imageResult({ attachmentHash: hash, filePath: source })],
    });
    const text = textBlock("text-1", 2002, `![pending](${source})`);

    const pending: Message = {
      ...assistantMessage("turn-img-pending", 2000),
      blocks: [tool, text],
      // Still consent/pending: no resolved entry yet, so no echo collapse.
      imageResolutions: [consentEntry(source)],
    };

    const driver = renderRenderedMessages({ messages: [pending] });
    const pendingContext = textSegmentContext(
      driver.result.current[0]?.segments ?? [],
    );
    expect(pendingContext?.deduplicatedTargetsBySource.has(source)).toBe(false);

    const committed: Message = {
      ...pending,
      // Fresh array identity so the turn signature invalidates.
      imageResolutions: [resolvedEntry(source, hash, {})],
    };
    driver.patch({ messages: [committed] });

    const committedContext = textSegmentContext(
      driver.result.current[0]?.segments ?? [],
    );
    expect(committedContext?.deduplicatedTargetsBySource.get(source)).toEqual({
      toolBlockId: "tool-img-1",
      rowId: "assistant:turn-img-pending",
    });
  });

  it("does not collapse when neither hash nor source matches any tool imageResults", () => {
    const assistant: Message = {
      ...assistantMessage("turn-img-unrelated", 2000),
      blocks: [
        toolCallWithImages({
          blockId: "tool-img-1",
          timestamp: 2001,
          imageResults: [
            imageResult({
              attachmentHash: "other-hash",
              filePath: "/generated/other.png",
            }),
          ],
        }),
        textBlock("text-1", 2002, "![local](/workspace/local.png)"),
      ],
      imageResolutions: [
        resolvedEntry("/workspace/local.png", "local-hash", {}),
      ],
    };

    const { result } = renderRenderedMessages({ messages: [assistant] });
    const context = textSegmentContext(result.current[0]?.segments ?? []);
    expect(context?.deduplicatedTargetsBySource.size ?? -1).toBe(0);
  });

  it("pins toolBlockId to the pre-steer row when the echo lives after a steer split", () => {
    // tool_call before steer, prose echo after: virtualized rows diverge, so
    // the projected rowId must name the card's slice (part:0), not the echo's.
    const source = "/generated/steered.png";
    const hash = "hash-steered-1";
    const content = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph" as const,
          content: [{ type: "text" as const, text: "steer follow-up" }],
        },
      ],
    };
    const assistant: Message = {
      ...assistantMessage("turn-img-steer-split", 2000),
      blocks: [
        toolCallWithImages({
          blockId: "tool-img-pre-steer",
          timestamp: 2001,
          imageResults: [imageResult({ attachmentHash: hash, filePath: null })],
        }),
        {
          type: "steer",
          blockId: "steer:queue-img",
          status: "completed",
          timestamp: 2002,
          queueItemId: "queue-img",
          messageId: "message-queue-img",
          mode: "safe_point",
          sender: null,
          content,
        },
        textBlock("text-post-steer", 2003, `![steered](${source})`),
      ],
      imageResolutions: [resolvedEntry(source, hash, {})],
    };
    const steered: Message = {
      ...userMessage("message-queue-img"),
      message: {
        kind: "user",
        content,
        browserAnnotations: [],
      },
      timestamp: 2002,
    };

    const { result } = renderRenderedMessages({
      messages: [assistant, steered],
    });

    expect(result.current.map((message) => message.role)).toEqual([
      "assistant",
      "user",
      "assistant",
    ]);
    // Pre-steer assistant slice owns the generation card.
    expect(result.current[0]?.id).toBe("assistant:turn-img-steer-split:part:0");
    // Post-steer echo slice is a different virtualized row.
    expect(result.current[2]?.id).toBe("assistant:turn-img-steer-split:part:1");

    const echoContext = textSegmentContext(result.current[2]?.segments ?? []);
    expect(echoContext).not.toBeNull();
    expect(echoContext?.deduplicatedTargetsBySource.get(source)).toEqual({
      toolBlockId: "tool-img-pre-steer",
      // Target row is the card's pre-steer slice, not the echo slice.
      rowId: "assistant:turn-img-steer-split:part:0",
    });
  });
});

describe("useRenderedMessages image resolution stable-row identity", () => {
  it.each(["focused", "detailed"] as const)(
    "refreshes an earlier chart without proof of unchanged records in %s",
    (recordView) => {
      const source = "/workspace/chart.png";
      const chart = (hash: string) => ({
        ...assistantMessage("chart", 100),
        blocks: [textBlock("plot", 101, `![chart](${source})`)],
        imageResolutions: [resolvedEntry(source, hash, {})],
      });
      const current = assistantMessage("current", 200);
      const driver = renderRenderedMessages({
        recordView,
        activeTurn: runningTurn("current"),
        runStatus: "running",
        messages: [chart("ha"), current],
        messageUpdate: { turnId: "current", indices: [1] },
      });
      driver.patch({ messages: [chart("hb"), current] });
      const context = textSegmentContext(driver.result.current[0].segments);
      expect(context?.resolutions[0].entry.attachmentHash).toBe("hb");
    },
  );

  it("keeps a reused block id scoped to its record across a steer and an owner change", () => {
    const source = "/workspace/chart 1.png";
    const chart = textBlock(
      "chart",
      2001,
      "![chart](/workspace/chart%201.png)",
    );
    const first = {
      ...assistantMessage("charts", 2000),
      messageId: "first",
      blocks: [chart],
    };
    const second: Message = {
      ...assistantMessage("charts", 2000),
      messageId: "second",
      blocks: [
        {
          type: "steer",
          blockId: "steer",
          status: "completed",
          timestamp: 2002,
          queueItemId: "queue",
          messageId: "prompt",
          mode: "safe_point",
          sender: null,
          content: CONTENT,
        },
        { ...chart, timestamp: 2003 },
      ],
      imageResolutions: [
        resolvedEntry("./chart.png", "hash-b", { canonicalSource: source }),
      ],
    };
    // No accompanying event or user row. The steer carries its own content.
    const driver = renderRenderedMessages({
      recordView: "detailed",
      messages: [first, second],
    });
    const pictures = () =>
      driver.result.current.flatMap((row) =>
        textSegmentContexts(row.segments).map(({ resolutions }) => {
          const picture = findAssistantImageResolution(
            resolutions,
            "/workspace/chart%201.png",
            (item) => item.entry,
          );
          return picture && [picture.messageId, picture.entry.attachmentHash];
        }),
      );
    expect(driver.result.current.map((row) => row.role)).toEqual([
      "assistant",
      "user",
      "assistant",
    ]);
    expect(pictures()).toEqual([null, ["second", "hash-b"]]);
    const resolved = {
      ...first,
      imageResolutions: [resolvedEntry(source, "hash-a", {})],
    };
    driver.patch({ messages: [resolved, second] });
    expect(pictures()).toEqual([
      ["first", "hash-a"],
      ["second", "hash-b"],
    ]);
    driver.patch({ messages: [{ ...resolved, messageId: "moved" }, second] });
    expect(pictures()).toEqual([
      ["moved", "hash-a"],
      ["second", "hash-b"],
    ]);
    driver.patch({
      recordView: "focused",
      messages: [first, { ...second, blocks: [chart] }],
    });
    expect(pictures()).toEqual([null, ["second", "hash-b"]]);
  });

  it("keeps same-source resolutions scoped to their owning message", () => {
    const source = "/workspace/shared.png";
    const first: Message = {
      ...assistantMessage("turn-shared", 2000),
      messageId: "assistant-first",
      blocks: [textBlock("text-first", 2001, `![first](${source})`)],
      imageResolutions: [resolvedEntry(source, "hash-first", {})],
    };
    const second: Message = {
      ...assistantMessage("turn-shared", 3000),
      messageId: "assistant-second",
      blocks: [textBlock("text-second", 3001, `![second](${source})`)],
      imageResolutions: [resolvedEntry(source, "hash-second", {})],
    };

    const { result } = renderRenderedMessages({ messages: [first, second] });
    const contexts = textSegmentContexts(result.current[0]?.segments ?? []);
    expect(contexts).toHaveLength(2);
    expect(contexts[0]?.resolutions[0]).toMatchObject({
      messageId: "assistant-first",
      entry: { attachmentHash: "hash-first" },
    });
    expect(contexts[1]?.resolutions[0]).toMatchObject({
      messageId: "assistant-second",
      entry: { attachmentHash: "hash-second" },
    });
  });

  it("threads buffered resolutions onto an ordinary standalone live row", () => {
    const source = "C:%5Cwork%5Cchart.png";
    const entry = resolvedEntry(source, "hash-live", {
      canonicalSource: "C:\\work\\chart.png",
    });
    const live = {
      turnId: "turn-live",
      sender: ASSISTANT_SENDER,
      blocks: [textBlock("text-live", 2001, `![chart](${source})`)],
      startedAt: 2000,
      blocksVersion: 1,
      imageResolutions: [
        {
          messageId: "assistant-live",
          entry,
        },
      ],
      imageResolutionsVersion: 1,
      timestamp: 2001,
      reasoningEffort: null,
      serviceTier: null,
    };
    const driver = renderRenderedMessages({
      liveAssistantMessage: live,
      runStatus: "running",
    });

    const context = textSegmentContext(
      driver.result.current[0]?.segments ?? [],
    );
    expect(context?.resolutions).toEqual([
      { messageId: "assistant-live", entry },
    ]);

    driver.patch({
      liveAssistantMessage: {
        ...live,
        blocks: [
          ...live.blocks,
          textBlock("text-live-future", 2002, `again ![chart](${source})`),
        ],
        blocksVersion: 2,
        imageResolutions: [
          {
            ...live.imageResolutions[0],
            entry: { ...entry, attachmentHash: "hash-live-updated" },
          },
        ],
        imageResolutionsVersion: 2,
      },
    });
    const updated = textSegmentContexts(
      driver.result.current[0]?.segments ?? [],
    );
    expect(
      updated.map((context) => context.resolutions[0]?.entry.attachmentHash),
    ).toEqual(["hash-live-updated", "hash-live-updated"]);
  });

  it("scopes merged live resolutions to the latest assistant message", () => {
    const source = "/workspace/shared-live.png";
    const first: Message = {
      ...assistantMessage("turn-live-shared", 2000),
      messageId: "assistant-first",
      blocks: [textBlock("text-first", 2001, `![first](${source})`)],
      imageResolutions: [resolvedEntry(source, "hash-first", {})],
    };
    const second: Message = {
      ...assistantMessage("turn-live-shared", 3000),
      messageId: "assistant-second",
      blocks: [textBlock("text-second", 3001, `![second](${source})`)],
      imageResolutions: [resolvedEntry(source, "hash-second", {})],
    };
    const live = {
      turnId: "turn-live-shared",
      sender: ASSISTANT_SENDER,
      blocks: [textBlock("text-live", 4001, `![live](${source})`)],
      startedAt: 2000,
      blocksVersion: 1,
      imageResolutions: [
        {
          messageId: "assistant-first",
          entry: resolvedEntry(source, "hash-first-live", {}),
        },
        {
          messageId: "assistant-second",
          entry: resolvedEntry(source, "hash-second-live", {}),
        },
      ],
      imageResolutionsVersion: 1,
      timestamp: 4001,
      reasoningEffort: null,
      serviceTier: null,
    };

    const { result } = renderRenderedMessages({
      messages: [first, second],
      liveAssistantMessage: live,
      runStatus: "running",
    });
    const contexts = textSegmentContexts(result.current[0]?.segments ?? []);
    expect(contexts.at(-1)?.resolutions).toEqual([
      {
        messageId: "assistant-second",
        entry: resolvedEntry(source, "hash-second-live", {}),
      },
    ]);
  });

  it("uses the live block owner while its persisted row still points to the prior message", () => {
    const source = "/workspace/live-owner.png";
    const first: Message = {
      ...assistantMessage("turn-live-owner", 2000),
      messageId: "assistant-first",
      blocks: [textBlock("text-first", 2001, `![first](${source})`)],
      imageResolutions: [],
    };
    const live = {
      turnId: "turn-live-owner",
      sender: ASSISTANT_SENDER,
      blocks: [textBlock("text-live", 3001, `![live](${source})`)],
      startedAt: 2000,
      blocksVersion: 1,
      imageResolutions: [
        {
          messageId: "assistant-second",
          entry: resolvedEntry(source, "hash-second-live", {}),
        },
      ],
      imageResolutionOwnerMessageId: "assistant-second",
      imageResolutionsVersion: 1,
      timestamp: 3001,
      reasoningEffort: null,
      serviceTier: null,
    };

    const { result } = renderRenderedMessages({
      messages: [first],
      liveAssistantMessage: live,
      runStatus: "running",
    });

    const context = textSegmentContexts(result.current[0]?.segments ?? []).at(
      -1,
    );
    expect(context?.resolutions).toEqual([
      {
        messageId: "assistant-second",
        entry: resolvedEntry(source, "hash-second-live", {}),
      },
    ]);
  });

  it("rebuilds only the assistant row whose imageResolutions record changed", () => {
    const turnA: Message = {
      ...assistantMessage("turn-a", 2000),
      blocks: [textBlock("text-a", 2001, "![a](/a.png)")],
      imageResolutions: [consentEntry("/a.png")],
    };
    const turnB: Message = {
      ...assistantMessage("turn-b", 3000),
      blocks: [textBlock("text-b", 3001, "![b](/b.png)")],
      imageResolutions: [consentEntry("/b.png")],
    };
    const user = userMessage("user-1");

    const driver = renderRenderedMessages({
      messages: [user, turnA, turnB],
    });
    const initial = driver.result.current;
    expect(initial).toHaveLength(3);

    let stable = computeStableChatTimelineRows(
      initial,
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );
    const rowABefore = stable.result.find((row) => row.id.includes("turn-a"));
    const rowBBefore = stable.result.find((row) => row.id.includes("turn-b"));
    expect(rowABefore).toBeDefined();
    expect(rowBBefore).toBeDefined();

    const updatedTurnA: Message = {
      ...turnA,
      imageResolutions: [resolvedEntry("/a.png", "hash-a", {})],
    };
    driver.patch({ messages: [user, updatedTurnA, turnB] });

    const next = driver.result.current;
    stable = computeStableChatTimelineRows(next, stable);

    const rowAAfter = stable.result.find((row) => row.id.includes("turn-a"));
    const rowBAfter = stable.result.find((row) => row.id.includes("turn-b"));
    expect(rowAAfter).toBeDefined();
    expect(rowBAfter).toBeDefined();

    // The resolution change must produce a new row identity for A only.
    expect(rowAAfter).not.toBe(rowABefore);
    expect(rowBAfter).toBe(rowBBefore);

    const contextA = textSegmentContext(rowAAfter?.segments ?? []);
    expect(contextA?.resolutions[0]?.entry.state).toBe("resolved");
    expect(contextA?.resolutions[0]?.entry.attachmentHash).toBe("hash-a");
  });

  it("threads image context onto text segments only", () => {
    const assistant: Message = {
      ...assistantMessage("turn-context", 2000),
      blocks: [
        toolCallWithImages({
          blockId: "tool-1",
          timestamp: 2001,
          imageResults: [],
        }),
        textBlock("text-1", 2002, "see ![x](/x.png)"),
      ],
      imageResolutions: [consentEntry("/x.png")],
    };

    const { result } = renderRenderedMessages({ messages: [assistant] });
    const segments = result.current[0]?.segments ?? [];
    const text = segments.find((segment) => segment.kind === "text");
    const tool = segments.find((segment) => segment.kind === "tool");
    expect(text).toBeDefined();
    expect(tool).toBeDefined();
    expect(
      text && "assistantImageContext" in text
        ? text.assistantImageContext
        : null,
    ).toMatchObject({
      epicId: "epic-1",
      chatId: "chat-1",
    });
    expect(
      tool && "assistantImageContext" in tool
        ? // tool segments must not carry assistant image context
          (tool as { assistantImageContext?: unknown }).assistantImageContext
        : undefined,
    ).toBeUndefined();
  });
});

/**
 * An assistant record persisted before `imageResolutions` existed, shaped the
 * way one actually reaches this projection at runtime.
 *
 * A snapshot delivered on the live schema line takes `ChatStreamClient`'s
 * SHALLOW parse path, which validates `chat.messages` with
 * `z.custom<Message>(isStructuralRecord)` - a structural check that runs none of
 * the zod defaults, so `imageResolutions: z.array(...).default([])` never fills.
 * (The DEEP path does fill it, which is why only the live line is exposed; both
 * halves of that contract are pinned in `chat-stream-client.test.ts`.) The value
 * arrives typed as present and genuinely `undefined`.
 *
 * The single assertion below is how a test states that: the declared type says
 * the field is always there, and the whole point of this fixture is a runtime
 * value that disagrees.
 */
function assistantMessageWithoutImageResolutions(
  turnId: string,
  timestamp: number,
  blocks: ReadonlyArray<ContentBlock>,
): Extract<Message, { role: "assistant" }> {
  const preImage: Omit<
    Extract<Message, { role: "assistant" }>,
    "imageResolutions"
  > = {
    role: "assistant",
    messageId: turnId,
    sender: ASSISTANT_SENDER,
    blocks: [...blocks],
    startedAt: timestamp,
    timestamp,
    turnId,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    // Deliberately no `imageResolutions` key.
  };
  return preImage as Extract<Message, { role: "assistant" }>;
}

describe("useRenderedMessages pre-image assistant records", () => {
  it("projects a record whose imageResolutions the shallow snapshot path never filled", () => {
    const source = "/generated/cat.png";
    const assistant = assistantMessageWithoutImageResolutions(
      "turn-pre-image",
      2000,
      [textBlock("text-1", 2001, `![cat](${source})`)],
    );

    // Missing image resolutions must neither break rendering nor hide prose.
    const { result } = renderRenderedMessages({ messages: [assistant] });

    expect(result.current).toHaveLength(1);
    expect(result.current[0]?.role).toBe("assistant");
    expect(result.current[0]?.id).toContain("turn-pre-image");
    const context = textSegmentContext(result.current[0]?.segments ?? []);
    expect(context?.deduplicatedTargetsBySource.get(source)).toBeUndefined();
  });

  it("keeps a stable memo signature across re-renders when the field is absent", () => {
    // `imageResolutionsIdentityToken` keys a WeakMap to build the memo
    // signature, so the absent case has to resolve to ONE shared array. A fresh
    // `[]` per read would mint a new identity on every projection, changing the
    // signature each time and defeating the cache - a silent re-render loop
    // rather than a crash, which is why it gets its own assertion.
    const assistant = assistantMessageWithoutImageResolutions(
      "turn-stable",
      2000,
      [textBlock("text-1", 2001, "Hello")],
    );

    const view = renderRenderedMessages({ messages: [assistant] });
    const first = view.result.current;
    view.patch({ runStatus: "idle" });

    expect(view.result.current).toBe(first);
  });
});
