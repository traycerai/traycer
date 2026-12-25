import { useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { LegendListRef } from "@legendapp/list/react";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { ChatTimeline } from "@/components/chat/chat-timeline";
import { ChatTimelineHeaderContext } from "@/components/chat/chat-timeline-header-context";
import { SandboxSetupCardFooter } from "@/components/sandbox-setup/sandbox-setup-card-footer";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import type { ChatMessage } from "@/stores/composer/chat-store";
import "@/index.css";

/**
 * The real transcript list with a setup card above its first row, for what the
 * space kept for the message box does to them. `window.__setSpace` changes that
 * space in one commit, as a message box that grows by a line does.
 * `?card=<px>` is the card's height.
 */
declare global {
  interface Window {
    __setSpace?: (px: number) => void;
  }
}

const CARD_PX = Number(
  new URLSearchParams(window.location.search).get("card") ?? 0,
);
const LINES = 12;

function message(index: number): ChatMessage {
  if (index % 2 === 0)
    return {
      ...makeMessage(index, "user"),
      persistentMessageId: `message-${String(index)}`,
    };
  return {
    ...makeMessage(index, "assistant"),
    segments: [
      {
        id: `message-${String(index)}:text`,
        kind: "text",
        markdown: Array.from(
          { length: LINES },
          (_unused, line) =>
            `- Point ${String(line)} names \`file-${String(line)}.ts\` and **why** it changed`,
        ).join("\n"),
        isStreaming: false,
      },
    ],
    completedAt: index,
    persistentMessageId: `message-${String(index)}`,
  };
}

const ROWS = transcriptListRows({
  window: null,
  rendered: Array.from({ length: 24 }, (_unused, index) => message(index)),
  splitLongTurns: true,
  oldHistory: null,
});
const NO_TOOL_BLOCKS: ReadonlySet<string> = new Set();
const noActions = (): null => null;
const nothing = (): void => undefined;

// Exported, though nothing imports them: `react(only-export-components)` reads a
// page with components and no exports as one that cannot refresh.
export function SetupCard(): ReactElement {
  return (
    <section
      data-testid="setup-card"
      className="flex flex-col justify-end border"
      style={{ height: `${String(CARD_PX)}px` }}
    >
      <SandboxSetupCardFooter
        actions={{
          primary: {
            label: "Save",
            onPress: nothing,
            working: false,
            disabled: false,
            offReason: null,
            opens: null,
          },
          secondary: null,
          openChat: null,
          discard: null,
        }}
        to={null}
        closedForm={null}
        onFocusReturned={nothing}
        form={null}
        message={null}
        onSave={null}
      />
    </section>
  );
}

const HEADER = CARD_PX === 0 ? null : <SetupCard />;

export function Fixture(): ReactElement {
  const [space, setSpace] = useState(100);
  const listRef = useRef<LegendListRef | null>(null);
  useLayoutEffect(() => {
    window.__setSpace = (px) => {
      flushSync(() => setSpace(px));
    };
  }, []);
  return (
    <ChatTimelineHeaderContext value={HEADER}>
      <ChatTimeline
        oldHistory={null}
        rows={ROWS}
        taskTitle="The message box's space"
        backgroundToolBlockIds={NO_TOOL_BLOCKS}
        getMessageActions={noActions}
        nextStepActions={null}
        listRef={listRef}
        initialScrollAtEnd={HEADER === null}
        contentInsetEndAdjustment={space}
        isTranscriptWindowInvalidated={false}
        data-testid="chat"
      />
    </ChatTimelineHeaderContext>
  );
}

const container = document.querySelector("#root");
if (container === null) throw new Error("fixture root missing");
createRoot(container).render(<Fixture />);
