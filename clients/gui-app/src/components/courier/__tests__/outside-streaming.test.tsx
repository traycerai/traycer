import { useChatDrawing } from "@/components/chat/use-chat-drawing";
import { NO_EXCHANGE_PEERS } from "../courier-bot-exchanges";
import { useMemo } from "react";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as outsideActivity from "@traycer/protocol/persistence/chat-transcript/outside-activity";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import {
  createActivityProjection,
  type FoldedOutsideRows,
} from "@/components/courier/courier-outside-folds";
import { outsideTurnEvents } from "@/components/courier/outside-events";
import {
  ownerRow,
  outsideRow,
  post,
  priya,
  reply,
  turn,
  type ContentBlock,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import {
  event,
  steer,
} from "@/components/courier/__tests__/courier-webhook-folds-support";
import { useFocusedLiveMessage } from "@/components/courier/use-focused-live-message";
import {
  DISPLAY,
  renderedInput,
} from "@/components/courier/__tests__/courier-send-fixtures";
import type { LiveAssistantMessage } from "@/stores/chats/chat-session-store";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import {
  transcriptListRows,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import {
  useRenderedMessages,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

const AT = new Date(2026, 11, 11, 9, 30).getTime();
const EMPTY_ROW_CONTEXT: RenderedMessagesInput["rowContext"] = {};
const NO_EVENTS: RenderedMessagesInput["events"] = [];

function liveMessage(
  blocks: ReadonlyArray<OpenContentBlock>,
): LiveAssistantMessage {
  return {
    turnId: "live-turn",
    sender: turn("sender-template", AT, []).sender,
    blocks,
    startedAt: AT + 5,
    blocksVersion: blocks.length,
    imageResolutions: [],
    imageResolutionsVersion: 0,
    timestamp: AT + 5 + blocks.length,
    reasoningEffort: null,
    serviceTier: null,
  };
}

function textBlock(
  blockId: string,
  text: string,
  messageId: string,
): ContentBlock {
  return {
    type: "text",
    blockId,
    status: "completed",
    timestamp: AT,
    text,
    providerNotice: null,
    answersEvent: { messageId },
  };
}

function streamBlock(text: string, messageId: string | null): OpenContentBlock {
  return {
    type: "text",
    blockId: "tail-text",
    status: "streaming",
    timestamp: AT + text.length,
    text,
    providerNotice: null,
    ...(messageId === null ? {} : { answersEvent: { messageId } }),
  };
}

function trackedArray<T>(
  items: ReadonlyArray<T>,
  walked: () => void,
): ReadonlyArray<T> {
  return new Proxy(items, {
    get(target, property, receiver) {
      if (
        property === Symbol.iterator ||
        property === "length" ||
        property === "some" ||
        property === "map" ||
        (typeof property === "string" && /^\d+$/.test(property))
      )
        walked();
      const value: unknown = Reflect.get(target, property, receiver);
      return value;
    },
  });
}

interface ProjectionHarnessInput {
  readonly messages: ReadonlyArray<Message>;
  readonly events: RenderedMessagesInput["events"];
  readonly live: LiveAssistantMessage | null;
  readonly focused: boolean;
  readonly skeleton: TranscriptWindow["skeleton"];
}

interface ProjectionResult {
  readonly folded: FoldedOutsideRows;
  readonly focusedLive: LiveAssistantMessage | null;
  readonly rendered: ReadonlyArray<ChatMessageModel>;
  readonly rows: ReadonlyArray<TranscriptListRow>;
}

function useProjection(input: ProjectionHarnessInput): ProjectionResult {
  const display = useMemo(() => ({ ...DISPLAY }), []);
  const focusedLive = useFocusedLiveMessage(input.live, input.focused);
  const baseInput = useMemo(
    () => ({ ...renderedInput(input.messages), rowContext: EMPTY_ROW_CONTEXT }),
    [input.messages],
  );
  const rendered = useRenderedMessages(
    { ...baseInput, events: input.events, liveAssistantMessage: focusedLive },
    display,
  );
  const { outsideEvents: events, renderedMessages } = useChatDrawing({
    messages: rendered,
    transcriptWindow: null,
    courierSkin: input.focused,
    exchangePeers: NO_EXCHANGE_PEERS,
    oldHistoryCutNow: null,
    judgingApprovalIds: useMemo(() => new Set<string>(), []),
    workerChanges: useMemo(() => new Map(), []),
  });
  const rows = useMemo(
    () =>
      transcriptListRows({
        window: null,
        rendered: renderedMessages,
        projected: rendered,
        splitLongTurns: true,
        oldHistory: null,
      }),
    [renderedMessages, rendered],
  );
  const project = useMemo(() => createActivityProjection(), []);
  const folded = useMemo(
    () =>
      project({
        rows,
        turnEvents: events,
        skeleton: input.skeleton,
        opened: new Set(),
      }),
    [events, input.skeleton, project, rows],
  );
  return { folded, focusedLive, rendered, rows };
}

function assistantTexts(result: ProjectionResult, turnId: string): string[] {
  return result.rendered.flatMap((message) =>
    message.turnId === turnId
      ? message.segments.flatMap((segment) =>
          segment.kind === "text" ? [segment.markdown] : [],
        )
      : [],
  );
}

function lines(result: FoldedOutsideRows) {
  return [...result.lines.values()];
}

function lineFor(result: FoldedOutsideRows, messageId: string) {
  const line = lines(result).find((candidate) =>
    candidate.conversations.some((conversation) =>
      conversation.parts.some((part) => part.arrival?.messageId === messageId),
    ),
  );
  if (!line) throw new Error(`missing line for ${messageId}`);
  return line;
}

function freshProjection(
  result: ProjectionResult,
  skeleton: TranscriptWindow["skeleton"],
): FoldedOutsideRows {
  return createActivityProjection()({
    rows: result.rows,
    turnEvents: outsideTurnEvents(result.rendered),
    skeleton,
    opened: new Set(),
  });
}

function outsideIntervals(): ReadonlyArray<Message> {
  return [
    outsideRow(priya("first", AT - 8)),
    turn("first-turn", AT - 7, [
      textBlock("first-text", "first text", "first"),
    ]),
    ownerRow("boundary-1", AT - 6),
    outsideRow(priya("second", AT - 5)),
    turn("middle-turn", AT - 4, [
      textBlock("middle-first", "old middle text", "second"),
      textBlock("middle-second", "middle sibling text", "second"),
    ]),
    ownerRow("boundary-2", AT - 3),
    outsideRow(priya("third", AT - 2)),
  ];
}

describe("focused streaming and outside activity projection", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does no transcript or index walk for a focused token and updates only its post interval", () => {
    let settledWalks = 0;
    let skeletonWalks = 0;
    const settled = trackedArray(
      outsideIntervals().filter((row) => row.role === "user"),
      () => {
        settledWalks += 1;
      },
    );
    const skeleton = trackedArray(
      Array.from({ length: 300 }, () => undefined),
      () => {
        skeletonWalks += 1;
      },
    );
    let live = liveMessage([streamBlock("a", null)]);
    const initialProps: ProjectionHarnessInput = {
      messages: settled,
      events: NO_EVENTS,
      live,
      focused: true,
      skeleton,
    };
    const driver = renderHook(useProjection, { initialProps });
    const initialLive = driver.result.current.focusedLive;
    const initialRendered = driver.result.current.rendered;
    settledWalks = 0;
    skeletonWalks = 0;
    live = {
      ...live,
      blocks: [streamBlock("a new token", null)],
      blocksVersion: 2,
    };
    driver.rerender({ ...initialProps, live });
    expect(driver.result.current.focusedLive).toBe(initialLive);
    expect(driver.result.current.rendered).toBe(initialRendered);
    expect(settledWalks).toBe(0);
    expect(skeletonWalks).toBe(0);

    const before = driver.result.current.folded;
    live = {
      ...live,
      blocks: [
        streamBlock("a new token", "third"),
        post("post-third", AT + 5, "third", {
          status: "posted",
          cause: null,
          dismissed: false,
        }),
      ],
      blocksVersion: 3,
    };
    driver.rerender({ ...initialProps, live });
    expect(lines(driver.result.current.folded)).toHaveLength(
      lines(before).length,
    );
    expect(lineFor(driver.result.current.folded, "first")).toBe(
      lineFor(before, "first"),
    );
    expect(lineFor(driver.result.current.folded, "second")).toBe(
      lineFor(before, "second"),
    );
    expect(driver.result.current.folded.targets.get("post-third")?.line).toBe(
      lineFor(before, "third").id,
    );
  });

  it("keeps worker tail and middle updates local across source replacement and new wrappers", () => {
    let skeletonWalks = 0;
    const skeleton = trackedArray(
      Array.from({ length: 300 }, () => undefined),
      () => {
        skeletonWalks += 1;
      },
    );
    const settled = outsideIntervals();
    let live = liveMessage([streamBlock("old tail text", "third")]);
    const classify = vi.spyOn(outsideActivity, "outsideBlockDisposition");
    const initialProps: ProjectionHarnessInput = {
      messages: settled,
      events: NO_EVENTS,
      live,
      focused: false,
      skeleton,
    };
    const driver = renderHook(useProjection, { initialProps });
    const firstLine = lineFor(driver.result.current.folded, "first");
    const secondLine = lineFor(driver.result.current.folded, "second");
    classify.mockClear();
    skeletonWalks = 0;
    live = {
      ...live,
      blocks: [streamBlock("tail text updated exactly", "third")],
      blocksVersion: 2,
    };
    driver.rerender({ ...initialProps, live });
    expect(assistantTexts(driver.result.current, "live-turn")).toContain(
      "tail text updated exactly",
    );
    expect(skeletonWalks).toBe(0);
    expect(classify.mock.calls.map(([block]) => block.answersEvent)).toEqual([
      "third",
    ]);
    expect(lineFor(driver.result.current.folded, "first")).toBe(firstLine);
    expect(lineFor(driver.result.current.folded, "second")).toBe(secondLine);

    const keysBeforeReplace = driver.result.current.rows.map((row) => row.key);
    const persistedTail = turn("live-turn", AT + 5, [
      textBlock("tail-text", "persisted tail exact", "third"),
    ]);
    classify.mockClear();
    skeletonWalks = 0;
    let persisted: ReadonlyArray<Message> = [
      ...settled.map((row) => ({ ...row })),
      persistedTail,
    ];
    driver.rerender({ ...initialProps, messages: persisted, live: null });
    expect(assistantTexts(driver.result.current, "live-turn")).toContain(
      "persisted tail exact",
    );
    expect(driver.result.current.rows.map((row) => row.key)).toEqual(
      keysBeforeReplace,
    );
    expect(skeletonWalks).toBe(0);
    expect(classify.mock.calls.map(([block]) => block.answersEvent)).toEqual([
      "third",
    ]);
    expect(driver.result.current.folded).toEqual(
      freshProjection(driver.result.current, skeleton),
    );

    const firstBeforeMiddle = lineFor(driver.result.current.folded, "first");
    const thirdBeforeMiddle = lineFor(driver.result.current.folded, "third");
    const keysBeforeMiddle = driver.result.current.rows.map((row) => row.key);
    classify.mockClear();
    skeletonWalks = 0;
    persisted = persisted.map((record): Message => {
      if (record.role !== "assistant" || record.turnId !== "middle-turn")
        return record;
      return {
        ...record,
        blocks: record.blocks.map((block) =>
          block.type === "text" && block.blockId === "middle-first"
            ? { ...block, text: "new exact middle text" }
            : block,
        ),
      };
    });
    driver.rerender({ ...initialProps, messages: persisted, live: null });
    expect(assistantTexts(driver.result.current, "middle-turn")).toContain(
      "new exact middle text",
    );
    expect(driver.result.current.rows.map((row) => row.key)).toEqual(
      keysBeforeMiddle,
    );
    expect(skeletonWalks).toBe(0);
    expect(classify.mock.calls.map(([block]) => block.answersEvent)).toEqual([
      "second",
      "second",
    ]);
    expect(lineFor(driver.result.current.folded, "first")).toBe(
      firstBeforeMiddle,
    );
    expect(lineFor(driver.result.current.folded, "third")).toBe(
      thirdBeforeMiddle,
    );
    expect(driver.result.current.folded).toEqual(
      freshProjection(driver.result.current, skeleton),
    );
  });

  it("skips classification for ordinary worker tokens until an outside post arrives", () => {
    const classify = vi.spyOn(outsideActivity, "outsideBlockDisposition");
    let skeletonWalks = 0;
    const skeleton = trackedArray(
      Array.from({ length: 300 }, () => undefined),
      () => {
        skeletonWalks += 1;
      },
    );
    const messages = Array.from({ length: 300 }, (_, i) =>
      ownerRow("local-" + String(i), AT - 400 + i),
    );
    let live = liveMessage([streamBlock("plain old text", null)]);
    const initialProps: ProjectionHarnessInput = {
      messages,
      events: NO_EVENTS,
      live,
      focused: false,
      skeleton,
    };
    const driver = renderHook(useProjection, { initialProps });
    skeletonWalks = 0;
    live = {
      ...live,
      blocks: [streamBlock("plain exact token", null)],
      blocksVersion: 2,
    };
    driver.rerender({ ...initialProps, live });
    expect(assistantTexts(driver.result.current, "live-turn")).toContain(
      "plain exact token",
    );
    expect(driver.result.current.folded.rows).toBe(driver.result.current.rows);
    expect(skeletonWalks).toBe(0);
    expect(classify).not.toHaveBeenCalled();

    const outside = post("posted", AT + 5, "cold-ask", {
      status: "posted",
      cause: null,
      dismissed: false,
    });
    driver.rerender({
      ...initialProps,
      live: { ...live, blocks: [...live.blocks, outside], blocksVersion: 3 },
    });
    expect(driver.result.current.folded.targets.has("posted")).toBe(true);
    driver.rerender({ ...initialProps, live });
    expect(driver.result.current.folded.lines.size).toBe(0);
  });

  it("shows a skippable send when the Focused starter loses provider history", () => {
    const starter = outsideRow(priya("starter", AT - 1));
    const skippable: ContentBlock = {
      ...reply("skippable-send", AT, null),
      reading: "skippable",
    };
    const started = event("turn.started", "outside-only", "starter", AT);
    const allowed: ReadonlyArray<Message> = [
      starter,
      turn("outside-only", AT, [skippable]),
    ];
    const excludedStarter: Message = {
      ...starter,
      providerHistory: "excluded",
    };
    const excluded: ReadonlyArray<Message> = [excludedStarter, allowed[1]];
    const skeleton: TranscriptWindow["skeleton"] = [];
    const initialProps: ProjectionHarnessInput = {
      messages: allowed,
      events: [started],
      live: null,
      focused: true,
      skeleton,
    };
    const driver = renderHook(useProjection, { initialProps });
    expect(
      driver.result.current.folded.closedOver.has("assistant:outside-only"),
    ).toBe(true);
    const changed = { ...initialProps, messages: excluded };
    driver.rerender(changed);
    expect(
      driver.result.current.folded.closedOver.has("assistant:outside-only"),
    ).toBe(false);
    expect(
      driver.result.current.folded.rows.some(
        (row) =>
          row.kind === "hydrated" && row.model.id === "assistant:outside-only",
      ),
    ).toBe(true);
    const fresh = renderHook(useProjection, { initialProps: changed });
    expect(driver.result.current.rendered).toEqual(
      fresh.result.current.rendered,
    );
    expect(driver.result.current.folded).toEqual(fresh.result.current.folded);
  });

  it.each(["excluded", "local"])(
    "rechecks a skippable helper send when the steer becomes %s",
    (kind) => {
      const starter = outsideRow(priya("ask", AT));
      const second = outsideRow(priya("second", AT + 1));
      const local = ownerRow("second", AT + 1);
      const replacement: Message =
        kind === "excluded"
          ? { ...second, providerHistory: "excluded" }
          : {
              ...local,
              message: { ...local.message, content: second.message.content },
            };
      const assistant = turn("tx", AT + 2, [
        steer("second", AT + 2),
        { ...reply("send", AT + 3, null), reading: "skippable" },
      ]);
      const initialProps: ProjectionHarnessInput = {
        messages: [starter, second, assistant],
        events: [
          event("turn.started", "tx", "ask", AT + 2),
          event("turn.completed", "tx", null, AT + 9),
        ],
        focused: false,
        skeleton: [],
        live: null,
      };
      const driver = renderHook(useProjection, { initialProps });
      expect(driver.result.current.folded.targets.has("send")).toBe(true);
      const changed = {
        ...initialProps,
        messages: [starter, replacement, assistant],
      };
      driver.rerender(changed);
      expect(driver.result.current.folded.targets.has("send")).toBe(false);
      const fresh = renderHook(useProjection, { initialProps: changed });
      expect(driver.result.current.folded).toEqual(fresh.result.current.folded);
    },
  );
});
