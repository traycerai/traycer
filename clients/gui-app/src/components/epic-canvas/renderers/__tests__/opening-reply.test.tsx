/**
 * What an opening draws of the reply (`useOpeningReply`), when it has nothing
 * left to draw (`useOpeningEnded`), and what its box's Stop does
 * (`useOpeningTurn`), from a real chat session fed host frames.
 */
import type { ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chatApprovalStateSchema,
  type ChatSnapshot,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { assistantRowId } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { Message } from "@traycer/protocol/persistence/epic/messages";
import {
  assistantRecord,
  botSend,
  botSendOf,
  opening as openingMessage,
} from "@/components/epic-canvas/__tests__/chat-tile-courier-reactions-fixtures";
import { DISPLAY } from "@/components/courier/__tests__/courier-send-fixtures";
import {
  useOpeningReply,
  type OpeningReply,
} from "@/components/epic-canvas/renderers/opening-reply";
import {
  useOpeningEnded,
  useOpeningTurn,
} from "@/components/epic-canvas/renderers/opening-session";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { openListedEpic } from "@/lib/chats/test-support/listed-epic";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createLegacyChatSessionHarness,
  emitLegacySnapshot,
  type LegacyChatSessionHarness,
} from "@/stores/chats/__tests__/chat-session-test-support";
import {
  answer,
  createHarness,
  focusedFrame,
  streamAt,
} from "@/stores/chats/__tests__/chat-transcript-views-harness";
import {
  CHAT_ID,
  EPIC_ID,
  indexChanged,
  snapshot as windowedSnapshot,
} from "@/stores/chats/__tests__/held-records-host-fixture";
import { skeletonEntry } from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import type { OpeningRows } from "@/stores/chats/rendered-messages";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  registerInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";

const viewport = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: (): boolean => viewport.phone,
}));

const IDENTITY = {
  epicId: "epic-opening-reply",
  chatId: "chat-opening-reply",
  hostId: "host-opening-reply",
  snapshotHostId: "host-opening-reply",
  userId: "owner-1",
};
const CHAT = {
  userId: IDENTITY.userId,
  hostId: IDENTITY.hostId,
  epicId: IDENTITY.epicId,
  chatId: IDENTITY.chatId,
};
const SENT = openingMessage();

function openingRows(): OpeningRows {
  if (SENT.role !== "user" || SENT.sender.type !== "user")
    throw new Error("expected the person's message");
  return {
    message: {
      messageId: SENT.messageId,
      content: SENT.message.content,
      attachments: [],
      settings: {
        harnessId: "claude",
        model: "claude-sonnet",
        permissionMode: "supervised",
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
        ultracode: false,
      },
      timestamp: SENT.timestamp,
      sender: SENT.sender,
    },
    followUps: [],
  };
}

const TEXT = {
  type: "text",
  blockId: "text-1",
  status: "completed",
  timestamp: 100,
  text: "The notes match.",
} as const;
const THINKING = {
  type: "reasoning",
  blockId: "thinking-1",
  status: "completed",
  timestamp: 100,
  content: "Compare both files.",
} as const;
const TOOL_CALL = {
  type: "tool_call",
  blockId: "tool-1",
  status: "completed",
  timestamp: 100,
  toolName: "Bash",
  agentMessageSend: null,
  agentMessageReceipt: null,
  error: null,
} as const;

const AGENT_ID = "7f1c9a52-3b1e-4c55-9d2a-0f4a6f0d9b11";
const ARTIFACT_PATH = `/home/me/.traycer/epics/${AGENT_ID}/artifacts/plan/index.md`;

function reply(...blocks: ReadonlyArray<Record<string, unknown>>): Message {
  return assistantRecord("reply", 100, blocks);
}

let session: LegacyChatSessionHarness;
beforeEach(() => {
  viewport.phone = false;
  session = createLegacyChatSessionHarness(IDENTITY);
  useAuthStore.setState({
    profile: {
      userId: IDENTITY.userId,
      userName: "Owner",
      email: "owner@example.com",
    },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  session.handle.dispose();
  useAuthStore.setState({ profile: null });
});

/** The host's snapshot of a chat whose turn runs, with `messages` in it. */
function snapshot(
  messages: ReadonlyArray<Message>,
  change: Partial<ChatSnapshot>,
): void {
  const callbacks = session.callbacks();
  act(() => {
    emitLegacySnapshot(
      {
        ...callbacks,
        onSnapshot: (frame) => {
          callbacks.onSnapshot({
            ...frame,
            snapshot: {
              ...frame.snapshot,
              chat: { ...frame.snapshot.chat, messages: [...messages] },
              runStatus: "running",
              turnInProgress: true,
              ...change,
            },
          });
        },
      },
      IDENTITY,
      { pendingFallback: undefined, pendingReturn: undefined },
    );
  });
}

/** The reply in a task that is not open yet. */
function openingReply(courierSkin: boolean): () => OpeningReply {
  return openingReplyOf(session.handle, courierSkin, null);
}

function openingReplyOf(
  handle: ChatSessionStoreHandle,
  courierSkin: boolean,
  task: OpenEpicStoreHandle | null,
): () => OpeningReply {
  const opening = openingRows();
  const { result } = renderHook(
    () =>
      useOpeningReply({
        session: handle,
        chat: CHAT,
        opening,
        courierSkin,
        displayContext: DISPLAY,
      }),
    {
      wrapper: (props: { readonly children: ReactNode }) => (
        <EpicSessionContext value={task}>{props.children}</EpicSessionContext>
      ),
    },
  );
  return () => result.current;
}

/** Who wrote each drawn row, and the text in it. */
function drawn(reading: OpeningReply): ReadonlyArray<readonly string[]> | null {
  return (
    reading.rows?.map((row) => [
      row.role,
      ...row.segments.map((segment) =>
        segment.kind === "text" ? segment.markdown : segment.kind,
      ),
    ]) ?? null
  );
}

describe("the reply an opening draws", () => {
  it("is nothing until the reply has text, and then its text under the message", () => {
    const reading = openingReply(false);
    expect(reading()).toEqual({ rows: null, needsLiveChat: false });
    snapshot([SENT], {});
    expect(reading()).toEqual({ rows: null, needsLiveChat: false });

    snapshot([SENT, reply(TEXT)], {});
    expect(drawn(reading())?.at(-1)).toEqual(["assistant", "The notes match."]);
    expect(reading().rows).toHaveLength(2);
    expect(reading().needsLiveChat).toBe(false);
  });

  it.each([
    ["thinking", THINKING],
    ["a tool call", TOOL_CALL],
  ])(
    "stops at %s, which asks for the live chat, whether it comes first or after text",
    (_name, part) => {
      const reading = openingReply(false);
      snapshot([SENT, reply(part, TEXT)], {});
      expect(reading()).toEqual({ rows: null, needsLiveChat: true });

      snapshot([SENT, reply(TEXT, part)], {});
      expect(drawn(reading())?.at(-1)).toEqual([
        "assistant",
        "The notes match.",
      ]);
      expect(reading().needsLiveChat).toBe(true);
    },
  );

  it.each([
    ["a path", ARTIFACT_PATH],
    ["a path in code", `\`${ARTIFACT_PATH}\``],
    ["code that holds a backtick", "``a ` b``"],
    ["a link", `[the whole plan](${ARTIFACT_PATH})`],
    ["an agent's id", AGENT_ID],
  ])(
    "leaves %s out until all of it is here, and takes nothing back",
    (_name, reference) => {
      const task = openListedEpic(CHAT.epicId, CHAT.hostId);
      const reading = openingReplyOf(session.handle, false, task);
      const text = `The plan is ${reference} and it holds.`;
      let before = "";
      for (let end = 1; end <= text.length; end += 1) {
        const written = {
          ...TEXT,
          status: "streaming",
          text: text.slice(0, end),
        };
        snapshot([SENT, reply(written)], {});
        const now = drawn(reading())?.at(-1)?.at(-1) ?? "";
        expect(text.startsWith(now)).toBe(true);
        expect(now.length).toBeGreaterThanOrEqual(before.length);
        if (now.length > "The plan is ".length)
          expect(now).toContain(reference);
        before = now;
      }
      expect(before).toBe(text);
      expect(reading().needsLiveChat).toBe(false);
      task.dispose();
    },
  );

  it("draws a word as it is being written", () => {
    const reading = openingReply(false);
    snapshot(
      [SENT, reply({ ...TEXT, status: "streaming", text: "The no" })],
      {},
    );
    expect(drawn(reading())?.at(-1)).toEqual(["assistant", "The no"]);
  });

  it.each([
    ["an agent's id before the task is open", "", AGENT_ID, null],
    ["a picture", "", "![chart](https://example.com/chart.png)", "open"],
    ["a diagram", "\n\n", "```mermaid\ngraph TD\n```\n", "open"],
    ["a wireframe in a list", "\n\n1. ", "```wireframe\n<p/>\n```\n", "open"],
  ])(
    "leaves a text to the live chat from %s on, and a bot's message whole",
    (_name, before, part, state) => {
      const task =
        state === null ? null : openListedEpic(CHAT.epicId, CHAT.hostId);
      const start = `See ${ARTIFACT_PATH} and ${before}`;
      const text = `${start}${part} now.`;
      const written = openingReplyOf(session.handle, false, task);
      snapshot([SENT, reply({ ...TEXT, text })], {});
      expect(drawn(written())?.at(-1)).toEqual(["assistant", start]);
      expect(written().needsLiveChat).toBe(true);

      const sent = openingReplyOf(session.handle, true, task);
      snapshot([SENT, botSendOf(text)], {});
      expect(sent()).toEqual({ rows: null, needsLiveChat: true });
      task?.dispose();
    },
  );

  it("draws an agent's id in an open task, which knows its name", () => {
    const text = `Agent ${AGENT_ID} is done.`;
    const task = openListedEpic(CHAT.epicId, CHAT.hostId);
    const reading = openingReplyOf(session.handle, true, task);
    snapshot([SENT, botSendOf(text)], {});
    expect(drawn(reading())?.at(-1)).toEqual(["assistant", text]);
    expect(reading().needsLiveChat).toBe(false);
    task.dispose();
  });

  it("is, in a bot's Focused view, what the bot sent the person; what it writes for itself first asks for the live chat", () => {
    const reading = openingReply(true);
    snapshot([SENT, reply(TEXT)], {});
    expect(reading()).toEqual({ rows: null, needsLiveChat: true });

    snapshot([SENT, reply(TEXT), botSend()], {});
    expect(drawn(reading())?.slice(1)).toEqual([
      ["assistant", "The release notes are consistent with the changelog."],
    ]);
    expect(reading().needsLiveChat).toBe(false);
  });

  it("stays drawn when the turn has ended and the host's Focused index rewrites its row, before the new copy is here", () => {
    const { handle, session: streams } = createHarness("focused", true);
    const stream = streamAt(streams, 0);
    const sentRow = {
      ...skeletonEntry(SENT.messageId),
      role: "user" as const,
    };
    const replyRow = skeletonEntry(assistantRowId("turn-reply"));
    const frame = windowedSnapshot({
      rowCount: 2,
      tailFromOrdinal: 0,
      tailMessages: [SENT, reply(TEXT)],
    });
    const reading = openingReplyOf(handle, false, null);
    act(() => {
      answer(
        stream,
        focusedFrame({
          ...frame,
          snapshot: { ...frame.snapshot, indexRevision: 0 },
        }),
      );
      stream.callbacks.onSkeletonChunk({
        kind: "skeletonChunk",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        chunk: {
          epoch: 1,
          fromOrdinal: 0,
          entries: [sentRow, replyRow],
          isFinal: true,
        },
      });
    });
    const withReply = drawn(reading());
    expect(withReply?.at(-1)).toEqual(["assistant", "The notes match."]);

    act(() => {
      stream.callbacks.onIndexChanged(
        indexChanged({
          epoch: 1,
          rowCount: 2,
          indexRevision: 1,
          changes: [
            {
              type: "updated",
              entries: [
                { ordinal: 1, entry: { ...replyRow, bodyDigest: "settled" } },
              ],
            },
          ],
        }),
      );
    });
    expect(stream.ranges).toHaveLength(1);
    expect(drawn(reading())).toEqual(withReply);
    handle.dispose();
  });

  it("leaves a chat that starts with earlier messages to the live chat", () => {
    const reading = openingReply(false);
    const earlier = assistantRecord("earlier", 10, [TEXT]);
    snapshot([earlier, SENT, reply(TEXT)], {});
    expect(reading().rows).toBeNull();
  });

  it("asks for the live chat once the first message is withdrawn, whose text only the live chat returns to the box", () => {
    const reading = openingReply(false);
    snapshot([SENT], {});
    expect(reading().needsLiveChat).toBe(false);
    snapshot([], {
      messageDelivery: {
        messageId: SENT.messageId,
        senderUserId: IDENTITY.userId,
        worktreeIntent: null,
        revision: 2,
        state: {
          phase: "withdrawn",
          code: "MESSAGE_START_INTERRUPTED",
          reason: "Stopped",
          missingHashes: [],
          restore: { content: openingRows().message.content },
          restoreClaimed: false,
        },
      },
    });
    expect(reading()).toEqual({ rows: null, needsLiveChat: true });
  });

  it("asks for the live chat while the chat waits for the person's approval", () => {
    const reading = openingReply(false);
    snapshot([SENT, reply(TEXT)], {
      pendingApprovals: [
        chatApprovalStateSchema.parse({
          approvalId: "approval-1",
          toolName: "Bash",
          description: "Run a command",
          input: null,
          requestedAt: 1,
        }),
      ],
    });
    expect(drawn(reading())?.at(-1)).toEqual(["assistant", "The notes match."]);
    expect(reading().needsLiveChat).toBe(true);
  });

  it("asks for the live chat while the bot asks the person a question", () => {
    const reading = openingReply(false);
    snapshot([SENT, reply(TEXT)], {
      pendingInterviews: [{ blockId: "question-1", requestedAt: 1 }],
    });
    expect(reading().needsLiveChat).toBe(true);
  });
});

describe("the end of an opening", () => {
  beforeEach(() => {
    const { message } = openingRows();
    registerInitialChatHandoff({
      ...CHAT,
      content: message.content,
      settings: message.settings,
      worktreeIntent: null,
      placement: null,
      opensNewTask: true,
      messageId: message.messageId,
      clientActionId: "action-first",
      createdAt: message.timestamp,
    });
  });
  afterEach(() => {
    useInitialChatHandoffStore.getState().resetForTests();
  });

  function openingEnded(): () => boolean {
    const { result } = renderHook(() => useOpeningEnded(CHAT, session.handle));
    return () => result.current;
  }

  function settleFirstMessage(): void {
    act(() => {
      useInitialChatHandoffStore.getState().consume(CHAT);
    });
  }

  it("waits for the live chat's list while the chat holds the settled message, unless the chat closes for good", () => {
    const ended = openingEnded();
    snapshot([SENT], {});
    settleFirstMessage();
    expect(ended()).toBe(false);

    act(() => {
      session.callbacks().onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: "CHAT_NOT_VISIBLE",
            reason: "No access.",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      );
    });
    expect(ended()).toBe(true);
  });

  it("waits for the live chat's list while this window sends the message to a chat that does not hold it yet", () => {
    const ended = openingEnded();
    snapshot([], {});
    const { message } = openingRows();
    act(() => {
      session.handle.store.getState().sendSeededUserMessage({
        messageId: message.messageId,
        clientActionId: "action-first",
        content: sendable(message.content),
        sender: message.sender,
        settings: message.settings,
        worktreeIntent: null,
      });
    });
    settleFirstMessage();
    expect(ended()).toBe(false);
  });

  it("comes at once for a message that is no longer on its way and that the chat does not hold", () => {
    const ended = openingEnded();
    snapshot([], {});
    expect(ended()).toBe(false);

    settleFirstMessage();
    expect(ended()).toBe(true);
  });
});

describe("Stop in an opening's box", () => {
  function openingTurn(awaitingDispatch: boolean) {
    const { result } = renderHook(() =>
      useOpeningTurn(session.handle, awaitingDispatch),
    );
    return () => result.current;
  }

  it("does nothing before the host's answer, and then stops the turn once, counted as the live chat's Stop is", () => {
    const turn = openingTurn(false);
    expect(turn()).toEqual({
      activeTurnStatus: "running",
      stopDisabled: false,
      onStopTurn: null,
    });

    snapshot([SENT], {});
    expect(turn().stopDisabled).toBe(false);
    const track = vi.spyOn(Analytics.getInstance(), "track");
    act(() => {
      turn().onStopTurn?.();
    });
    expect(session.sent).toEqual([
      expect.objectContaining({ kind: "stop", fromStopButton: true }),
    ]);
    expect(track.mock.calls).toEqual([
      [AnalyticsEvent.ChatStopped, { scope: "current" }],
    ]);
    expect(turn().stopDisabled).toBe(true);
  });

  it("does nothing while the first message waits for its dispatch, and no turn runs", () => {
    const turn = openingTurn(true);
    snapshot([], { runStatus: "idle", turnInProgress: false });
    expect(turn()).toEqual({
      activeTurnStatus: "running",
      stopDisabled: false,
      onStopTurn: null,
    });
  });

  it("does nothing on a phone, where the live chat asks first", () => {
    viewport.phone = true;
    const turn = openingTurn(false);
    snapshot([SENT], {});
    expect(turn().onStopTurn).toBeNull();
  });
});
