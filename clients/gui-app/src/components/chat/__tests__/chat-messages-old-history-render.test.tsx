import { cleanup, fireEvent } from "@testing-library/react";
import type { ComponentProps, ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  FOLDED,
  OLD_ROWS,
  TRANSCRIPT,
  UNFOLDED,
  cleanUpOldHistoryEnvironment,
  foldToggle,
  installOldHistoryEnvironment,
  mount,
  proseRow,
  scene,
  settle,
} from "./chat-messages-old-history-helpers";

/**
 * Record oldHistory on every render. Changing its identity rebuilds the
 * renderer and makes LegendList redraw every mounted row during streaming.
 */
const handed = vi.hoisted(() => ({
  oldHistory: [] as unknown[],
}));

vi.mock("@/components/chat/chat-timeline", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/chat/chat-timeline")>();
  return {
    ...actual,
    ChatTimeline: function RecordingChatTimeline(
      props: ComponentProps<typeof actual.ChatTimeline>,
    ): ReactElement {
      handed.oldHistory.push(props.oldHistory);
      return <actual.ChatTimeline {...props} />;
    },
  };
});

beforeEach(() => {
  handed.oldHistory.length = 0;
  installOldHistoryEnvironment();
});

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

/** The transcript with its newest assistant row's text grown, as a streamed chunk does. */
function streamed(
  rows: readonly ChatMessage[],
  chunks: number,
): readonly ChatMessage[] {
  const last = rows.length - 1;
  return rows.map((row, index) =>
    index === last
      ? {
          ...row,
          segments: [
            {
              id: "streamed-prose",
              kind: "text" as const,
              markdown: "word ".repeat(chunks),
              isStreaming: true,
            },
          ],
        }
      : row,
  );
}

/** The distinct old-history objects the timeline was handed. */
function distinctOldHistory(): number {
  return new Set(handed.oldHistory).size;
}

describe("what an old chat's list hands its timeline while a turn streams", () => {
  it("is one and the same old-history object, with the chat not folded", async () => {
    const rows = [...OLD_ROWS, proseRow(2, "", 300, true)];
    const view = mount(scene(UNFOLDED, rows));
    await settle();

    for (let chunk = 1; chunk <= 3; chunk += 1) {
      view.update({ messages: streamed(rows, chunk) });
      await settle();
    }

    expect(handed.oldHistory.length).toBeGreaterThan(3);
    expect(distinctOldHistory()).toBe(1);
    expect(handed.oldHistory[0]).not.toBeNull();
  });

  it("is one and the same old-history object, with the chat folded and the fold closed", async () => {
    const rows = [
      ...TRANSCRIPT.slice(0, 3),
      proseRow(3, "starting", 5_100, true),
    ];
    const view = mount(scene(FOLDED, rows));
    await settle();

    for (let chunk = 1; chunk <= 3; chunk += 1) {
      view.update({ messages: streamed(rows, chunk) });
      await settle();
    }

    expect(handed.oldHistory.length).toBeGreaterThan(3);
    expect(distinctOldHistory()).toBe(1);
  });

  it("is one and the same old-history object, with the fold open", async () => {
    const rows = [
      ...TRANSCRIPT.slice(0, 3),
      proseRow(3, "starting", 5_100, true),
    ];
    const view = mount(scene(FOLDED, rows));
    await settle();
    fireEvent.click(foldToggle());
    await settle();
    const afterOpening = handed.oldHistory.length;

    for (let chunk = 1; chunk <= 3; chunk += 1) {
      view.update({ messages: streamed(rows, chunk) });
      await settle();
    }

    expect(handed.oldHistory.length).toBeGreaterThan(afterOpening);
    expect(new Set(handed.oldHistory.slice(afterOpening - 1)).size).toBe(1);
  });

  it("changes when the old conversation folds, so the rows are drawn again then", async () => {
    const view = mount(scene(UNFOLDED, TRANSCRIPT));
    await settle();

    view.update({ oldHistory: FOLDED });
    await settle();

    expect(distinctOldHistory()).toBeGreaterThan(1);
  });
});
