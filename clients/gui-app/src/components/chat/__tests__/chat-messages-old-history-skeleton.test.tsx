import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { CHAT_ANCHOR_SETTLE_FALLBACK_MS } from "@/components/chat/chat-messages";
import { requestAnswerMessageId } from "@/components/chat/segments/use-request-session";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  CUT_AT,
  FOLDED,
  TRANSCRIPT,
  cleanUpOldHistoryEnvironment,
  foldToggle,
  installOldHistoryEnvironment,
  mount,
  type Mounted,
  scene,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";
import { advanceLegendListTime } from "./legend-list-test-environment";

vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerPrItems: () => [],
}));

// The rows' own drawing is not the claim here, and a placeholder or a row of
// the windowed line needs a host connection the real one reads.
vi.mock("@/components/chat/chat-message", () => ({
  ChatMessage: function MockChatMessage(props: {
    message: ChatMessage;
  }): ReactElement {
    return <div data-testid={`mock-message-${props.message.id}`} />;
  },
}));

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

/**
 * An old chat on the windowed line, with its old rows not hydrated: five rows,
 * the first two older than the cut and known to the client only by the
 * skeleton, the next two hers and the reply, held, and a newer row the skeleton
 * names but the client has not hydrated.
 */
function windowWithOldRowsUnhydrated() {
  const times = [100, 200, CUT_AT, 5_100, 6_000];
  return windowOf({
    rowCount: 5,
    spans: [span(2, ["message-2", "message-3"])],
    skeleton: times.map((createdAt, ordinal) => ({
      ...skeletonEntry(`message-${String(ordinal)}`),
      createdAt,
    })),
    skeletonComplete: true,
    invalidated: false,
  });
}

async function jumpTo(
  view: Mounted,
  messageId: string,
  requestId: number,
): Promise<void> {
  view.update({
    scrollRequest: { kind: "message", messageId, blockId: null, requestId },
  });
  await settle();
  await act(async () => {
    await advanceLegendListTime(CHAT_ANCHOR_SETTLE_FALLBACK_MS + 150);
  });
}

describe("a jump to an old row only the skeleton knows", () => {
  it("opens the closed fold, its body not held", async () => {
    const view = mount({
      ...scene(FOLDED, TRANSCRIPT.slice(2)),
      transcriptWindow: windowWithOldRowsUnhydrated(),
    });
    await settle();
    expect(foldToggle().getAttribute("data-state")).toBe("closed");

    await jumpTo(view, "message-1", 11);

    expect(foldToggle().getAttribute("data-state")).toBe("open");
  });

  it("leaves the fold closed for a row below the cut", async () => {
    const view = mount({
      ...scene(FOLDED, TRANSCRIPT.slice(2)),
      transcriptWindow: windowWithOldRowsUnhydrated(),
    });
    await settle();

    await jumpTo(view, "message-3", 12);

    expect(foldToggle().getAttribute("data-state")).toBe("closed");
    expect(screen.queryByTestId("mock-message-message-3")).not.toBeNull();
  });

  it("leaves the fold closed for a new row only the skeleton knows", async () => {
    const view = mount({
      ...scene(FOLDED, TRANSCRIPT.slice(2)),
      transcriptWindow: windowWithOldRowsUnhydrated(),
    });
    await settle();

    await jumpTo(view, "message-4", 14);

    expect(foldToggle().getAttribute("data-state")).toBe("closed");
  });

  it("leaves the fold closed for a row the skeleton does not name", async () => {
    const view = mount({
      ...scene(FOLDED, TRANSCRIPT.slice(2)),
      transcriptWindow: windowWithOldRowsUnhydrated(),
    });
    await settle();

    await jumpTo(view, "message-unknown", 13);

    expect(foldToggle().getAttribute("data-state")).toBe("closed");
  });
});

it("keeps an unknown old row in the fold without showing an unknown appended tail", async () => {
  const skeleton = [
    undefined,
    { ...skeletonEntry("message-1"), createdAt: 200 },
    { ...skeletonEntry("message-2"), createdAt: CUT_AT },
    { ...skeletonEntry("message-3"), createdAt: 5_100 },
  ];
  const held = [span(2, ["message-2", "message-3"])];
  const view = mount({
    ...scene(FOLDED, TRANSCRIPT.slice(2)),
    transcriptWindow: windowOf({
      rowCount: 4,
      spans: [],
      staleSpans: held,
      skeleton,
      skeletonComplete: false,
      invalidated: false,
    }),
  });
  await settle();
  expect(foldToggle().getAttribute("data-state")).toBe("closed");
  expect(screen.getByTestId("mock-message-message-2")).not.toBeNull();

  view.update({
    transcriptWindow: windowOf({
      rowCount: 5,
      spans: [],
      staleSpans: held,
      skeleton,
      skeletonComplete: false,
      invalidated: false,
    }),
  });
  await settle();
  const placeholderOrdinals = (): (string | null)[] =>
    screen
      .queryAllByTestId("chat-transcript-placeholder-row")
      .map((row) => row.getAttribute("data-ordinal"));
  expect(placeholderOrdinals()).not.toContain("4");

  fireEvent.click(foldToggle());
  await settle();
  expect(foldToggle().getAttribute("data-state")).toBe("open");
  expect(placeholderOrdinals()).toContain("0");
  expect(placeholderOrdinals()).not.toContain("4");
});

it("hides an indexed interview answer until delivery while keeping a human send placeholder", async () => {
  const answerId = requestAnswerMessageId("interview-1");
  const answer: ChatMessage = {
    ...userRow(4, "An interview answer", 6_000),
    id: answerId,
    persistentMessageId: answerId,
    agentSenderInfo: {
      agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
      senderTitle: null,
      expectReply: false,
      responseId: null,
    },
  };
  const humanId = "message-5";
  const skeleton = [
    ...TRANSCRIPT.map((row) => ({
      ...skeletonEntry(row.id),
      role: row.role,
      createdAt: row.createdAt,
    })),
    { ...skeletonEntry(answerId), role: "user" as const, sentByAgent: true },
    { ...skeletonEntry(humanId), role: "user" as const, sentByAgent: false },
  ];
  const held = span(
    0,
    TRANSCRIPT.map((row) => row.id),
  );
  const view = mount({
    ...scene(null, TRANSCRIPT),
    transcriptWindow: windowOf({
      rowCount: TRANSCRIPT.length,
      spans: [held],
      skeleton: skeleton.slice(0, TRANSCRIPT.length),
      skeletonComplete: true,
      invalidated: false,
    }),
  });
  await settle();
  expect(screen.getByTestId("mock-message-message-2")).not.toBeNull();

  view.update({
    transcriptWindow: windowOf({
      rowCount: skeleton.length,
      spans: [held],
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    }),
  });
  await settle();
  const placeholderOrdinals = (): (string | null)[] =>
    screen
      .queryAllByTestId("chat-transcript-placeholder-row")
      .map((row) => row.getAttribute("data-ordinal"));
  expect(placeholderOrdinals()).not.toContain("4");
  expect(placeholderOrdinals()).toContain("5");
  expect(screen.queryByTestId(`mock-message-${answerId}`)).toBeNull();

  view.update({
    messages: [...TRANSCRIPT, answer],
    transcriptWindow: windowOf({
      rowCount: skeleton.length,
      spans: [held, span(4, [answerId])],
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    }),
  });
  await settle();
  const drawnAnswer = screen.getByTestId(`mock-message-${answerId}`);
  expect(getComputedStyle(drawnAnswer).visibility).toBe("visible");
  expect(getComputedStyle(drawnAnswer).display).not.toBe("none");
  expect(placeholderOrdinals()).toContain("5");
});
