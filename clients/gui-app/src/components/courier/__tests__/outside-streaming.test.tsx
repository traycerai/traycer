import { useMemo } from "react";
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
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
  turn,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import { useFocusedLiveMessage } from "@/components/courier/use-focused-live-message";
import {
  DISPLAY,
  renderedInput,
} from "@/components/courier/__tests__/courier-send-fixtures";
import type { LiveAssistantMessage } from "@/stores/chats/chat-session-store";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import { useRenderedMessages } from "@/stores/chats/rendered-messages";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

const AT = new Date(2026, 11, 11, 9, 30).getTime();

function liveAssistantMessage(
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

function streamToken(text: string): OpenContentBlock {
  return {
    type: "text",
    blockId: "streaming-text",
    status: "streaming",
    timestamp: AT + text.length,
    text,
    providerNotice: null,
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
  readonly live: LiveAssistantMessage;
  readonly focused: boolean;
  readonly skeleton: TranscriptWindow["skeleton"];
}

function useProjection(input: ProjectionHarnessInput): {
  readonly folded: FoldedOutsideRows;
  readonly focusedLive: LiveAssistantMessage | null;
  readonly rendered: ReadonlyArray<ChatMessageModel>;
} {
  const focusedLive = useFocusedLiveMessage(input.live, input.focused);
  const baseInput = useMemo(
    () => renderedInput(input.messages),
    [input.messages],
  );
  const rendered = useRenderedMessages(
    {
      ...baseInput,
      liveAssistantMessage: focusedLive,
    },
    DISPLAY,
  );
  const events = useMemo(() => outsideTurnEvents(rendered), [rendered]);
  const rows = useMemo(
    () =>
      transcriptListRows({
        window: null,
        rendered,
        projected: rendered,
        splitLongTurns: true,
        oldHistory: null,
      }),
    [rendered],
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
  return { folded, focusedLive, rendered };
}

function lines(result: FoldedOutsideRows) {
  return [...result.lines.values()];
}

describe("focused streaming and outside activity projection", () => {
  it("does no transcript or index walk for a focused text token and reuses unaffected lines for a post", () => {
    let settledWalks = 0;
    let skeletonWalks = 0;
    const settled = trackedArray(
      [
        outsideRow(priya("first", AT - 5)),
        ownerRow("boundary-1", AT - 4),
        outsideRow(priya("second", AT - 3)),
        ownerRow("boundary-2", AT - 2),
        outsideRow(priya("third", AT - 1)),
      ],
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
    let live = liveAssistantMessage([streamToken("a")]);
    const driver = renderHook(
      ({ state }: { readonly state: ProjectionHarnessInput }) =>
        useProjection(state),
      {
        initialProps: {
          state: { messages: settled, live, focused: true, skeleton },
        },
      },
    );

    const initialFocusedLive = driver.result.current.focusedLive;
    const initialRendered = driver.result.current.rendered;
    settledWalks = 0;
    skeletonWalks = 0;
    live = {
      ...live,
      blocks: [streamToken("a new token")],
      blocksVersion: 2,
      timestamp: AT + 2,
    };
    driver.rerender({
      state: { messages: settled, live, focused: true, skeleton },
    });

    expect(driver.result.current.focusedLive).toBe(initialFocusedLive);
    expect(driver.result.current.rendered).toBe(initialRendered);
    expect(settledWalks).toBe(0);
    expect(skeletonWalks).toBe(0);
    const beforePostLines = lines(driver.result.current.folded);
    const connectorPostBlock = post("post-third", AT + 5, "third", {
      status: "posted",
      cause: null,
      dismissed: false,
    });
    live = {
      ...live,
      blocks: [streamToken("a new token"), connectorPostBlock],
      blocksVersion: 3,
      timestamp: AT + 5,
    };
    driver.rerender({
      state: { messages: settled, live, focused: true, skeleton },
    });

    const afterPostLines = lines(driver.result.current.folded);
    expect(afterPostLines).toHaveLength(beforePostLines.length);
    const isThirdLine = (line: (typeof beforePostLines)[number]): boolean =>
      line.conversations.some((conversation) =>
        conversation.parts.some((part) => part.arrival?.messageId === "third"),
      );
    const unaffectedLines = beforePostLines.filter(
      (line) => !isThirdLine(line),
    );
    expect(unaffectedLines).toHaveLength(2);
    for (const line of unaffectedLines) {
      expect(afterPostLines.find((candidate) => candidate.id === line.id)).toBe(
        line,
      );
    }
    const changedLine = afterPostLines.find(isThirdLine);
    expect(changedLine).not.toBe(beforePostLines.find(isThirdLine));
    expect(changedLine?.answered).toBe(1);
  });
});
