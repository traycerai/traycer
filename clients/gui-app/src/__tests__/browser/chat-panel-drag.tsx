import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatMessages } from "@/components/chat/chat-messages";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { SplitResizeHandle } from "@/components/epic-canvas/canvas/resize-handle";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import "@/index.css";

/**
 * The real `ChatMessages` beside another pane, with the canvas's real
 * `SplitResizeHandle` between them and an editable box under the transcript,
 * as the composer's is.
 * `?turns=<n>` sizes the chat; every answer has what a long answer is made of:
 * paragraphs, a list, a code block and a table.
 */
const TURNS = Number(
  new URLSearchParams(window.location.search).get("turns") ?? 12,
);

function answer(index: number): string {
  const paragraph =
    "The rows out of view keep their width, and the rows on screen follow. ".repeat(
      6,
    );
  return [
    `Answer ${String(index)}. ${paragraph}`,
    Array.from(
      { length: 6 },
      (_unused, item) => `- Point ${String(item + 1)}: ${paragraph}`,
    ).join("\n"),
    `\`\`\`ts\n${Array.from(
      { length: 12 },
      (_unused, line) =>
        `export const value${String(line)} = compute(${String(line)});`,
    ).join("\n")}\n\`\`\``,
    [
      "| Part | What it does | Cost |",
      "| --- | --- | --- |",
      ...Array.from(
        { length: 5 },
        (_unused, row) => `| Part ${String(row + 1)} | ${paragraph} | low |`,
      ),
    ].join("\n"),
    paragraph,
  ].join("\n\n");
}

const MESSAGES: ReadonlyArray<ChatMessage> = Array.from(
  { length: TURNS * 2 },
  (_unused, index) => {
    const id = `message-${String(index)}`;
    if (index % 2 === 0) {
      return {
        ...makeMessage(index, "user"),
        content: `Question ${String(index / 2)}: how does the drag stay smooth?`,
        persistentMessageId: id,
      };
    }
    return {
      ...makeMessage(index, "assistant"),
      segments: [
        {
          id: `${id}:text`,
          kind: "text" as const,
          markdown: answer(index),
          isStreaming: false,
        },
      ],
      completedAt: index,
      persistentMessageId: id,
    };
  },
);

const NO_REWRITES: ReadonlySet<string> = new Set();

export function Fixture() {
  const [sizes, setSizes] = useState<ReadonlyArray<number>>([0.5, 0.5]);
  const subagentDrillIn = useSubagentDrillIn(true);
  return (
    <div className="flex h-full w-full">
      <div
        data-split-child=""
        data-testid="chat-pane"
        className="flex min-w-0 basis-0 flex-col"
        style={{ flexGrow: sizes[0] }}
      >
        <div className="flex min-h-0 flex-1 flex-col" data-active="true">
          <TileMinimapScope tileInstanceId="chat-panel-drag-tile">
            <ChatMessages
              taskTitle="Chat beside a divider"
              taskId="chat-panel-drag"
              epicId="chat-panel-drag-epic"
              hostId={null}
              payerHostId={null}
              messages={MESSAGES}
              transcriptWindow={null}
              onVisibleOrdinalRangeChange={() => undefined}
              onFindReadOrdinalChange={() => undefined}
              baselineEpoch={0}
              hydrationSequence={0}
              coldRewrittenMessageIds={NO_REWRITES}
              backgroundItems={undefined}
              getMessageActions={() => null}
              nextStepActions={null}
              instanceId="chat-panel-drag-tile"
              visible
              systemOverlayActive={false}
              scrollRequest={null}
              onScrollRequestSettled={null}
              onReaderMoved={null}
              layoutHandleRef={null}
              composerOverlayHeight={0}
              subagentDrillIn={subagentDrillIn}
            />
          </TileMinimapScope>
        </div>
        <div
          role="textbox"
          aria-label="Message"
          tabIndex={0}
          contentEditable
          className="h-16 shrink-0 border-t bg-canvas p-2"
        />
      </div>
      <SplitResizeHandle
        groupId="chat-panel-drag-group"
        index={0}
        direction="horizontal"
        sizes={sizes}
        minChildPx={120}
        className={undefined}
        onCommitSizes={(_groupId, next) => {
          setSizes(next);
        }}
      />
      <div
        data-split-child=""
        className="min-w-0 basis-0 bg-muted"
        style={{ flexGrow: sizes[1] }}
      />
    </div>
  );
}

const container = document.querySelector("#root");
if (container === null) throw new Error("fixture root missing");
createRoot(container).render(<Fixture />);
