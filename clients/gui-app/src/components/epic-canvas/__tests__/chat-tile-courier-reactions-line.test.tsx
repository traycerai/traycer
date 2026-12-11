import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import { messageSchema } from "@traycer/protocol/persistence/epic/schemas";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type {
  ChatKind,
  ChatRecordSummaryV17,
  ChatRecordSummaryV110,
} from "@traycer/protocol/host/epic/chat-records";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
} from "@/lib/registries/epic-session-registry";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  EPIC_ID,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";

// A bot's bubble offers React, and a pick is sent, only while the chat's serving host has negotiated
// `chat.subscribe` 1.53 or newer: a host below it would take the reaction for
// a typed message and run it. The line is read again at the pick.

const REPLY_MESSAGE_ID = "message-bot-reply";
const SEND_BLOCK_ID = "bot-send-1";

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  // The bubble view, not Detailed.
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
});
afterEach(() => {
  resetNegotiatedStreamVersions();
  cleanUpQueueEditTileTest();
});

function laneHostId(): string {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  const host = getEpicSessionHandleHostId(handle);
  if (host === null) throw new Error("expected the session's host");
  return host;
}

function negotiate(minor: number): void {
  act(() => {
    recordNegotiatedStreamMethodVersions(
      laneHostId(),
      new Map([["chat.subscribe", { major: 1, minor }]]),
    );
  });
}

/** The tile's chat as a stated bot of the task, which draws as a conversation. */
function publishBot(): void {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  const kind: ChatKind = "bot";
  const record: ChatRecordSummaryV17 & Pick<ChatRecordSummaryV110, "chatKind"> =
    {
      chatId: CHAT_ARTIFACT.id,
      ownerUserId: "owner-1",
      originHostId: laneHostId(),
      title: CHAT_ARTIFACT.name,
      isTitleEditedByUser: false,
      parentChatId: null,
      createdAt: 0,
      updatedAt: 0,
      archived: false,
      archivedAt: null,
      runSettingsSummary: null,
      revision: 2,
      visibility: "private",
      origin: "own",
      docResident: false,
      head: null,
      evicted: false,
      pendingMove: false,
      chatKind: kind,
    };
  act(() => {
    handle.store.getState().applyChatRecords([record], null);
  });
}

/** A person's ❤️ under the bot's send, as the host stores it: a person send. */
interface Reactor {
  readonly userId: string;
  /** Any short string: a newer client's emoji is stored as it was sent. */
  readonly emoji: string;
  readonly onBlockId: string;
}

function reactor(userId: string, emoji: string): Reactor {
  return { userId, emoji, onBlockId: SEND_BLOCK_ID };
}

/** A reaction's content as a newer client or a malformed row stores it. */
function rawReactionContent(reaction: {
  readonly onMessageId: string;
  readonly onBlockId: string;
  readonly emoji: string;
}): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "personReaction",
            attrs: reaction,
            content: [{ type: "text", text: reaction.emoji }],
          },
        ],
      },
    ],
  };
}

/** The host's snapshot with one bot reply to the person, and each of `reactors`' ❤️ under it. */
function emitBotReply(
  reactors: ReadonlyArray<Reactor>,
  botStamp: string | null,
): void {
  const callbacks = chatHarness.callbacks();
  act(() => {
    emitChatSnapshot(
      {
        ...callbacks,
        onSnapshot: (frame) => {
          callbacks.onSnapshot({
            ...frame,
            snapshot: {
              ...frame.snapshot,
              chat: {
                ...frame.snapshot.chat,
                messages: [
                  ...frame.snapshot.chat.messages,
                  messageSchema.parse({
                    role: "assistant",
                    messageId: REPLY_MESSAGE_ID,
                    startedAt: 2,
                    sender: {
                      type: "agent",
                      harnessId: "claude",
                      agentId: "claude",
                      displayName: "Claude",
                      reply: { expectsReply: false },
                      inReplyTo: null,
                    },
                    blocks: [
                      {
                        type: "tool_call",
                        blockId: SEND_BLOCK_ID,
                        status: "completed",
                        timestamp: 3,
                        toolName: "mcp__traycer_a2a__traycer_send_message",
                        agentMessageSend: {
                          receiverAgentId: COURIER_PERSON_RECIPIENT,
                          message: "The bot's bubble text",
                          responseId: null,
                          expectReply: false,
                        },
                        agentMessageReceipt: null,
                        error: null,
                      },
                      ...(botStamp === null
                        ? []
                        : [
                            {
                              type: "tool_call",
                              blockId: "bot-react-1",
                              status: "completed",
                              timestamp: 3,
                              toolName: "mcp__traycer_a2a__traycer_react",
                              personReaction: {
                                messageId: "message-1",
                                emoji: botStamp,
                              },
                              agentMessageReceipt: null,
                              error: null,
                            },
                          ]),
                    ],
                    timestamp: 3,
                    turnId: "turn-1",
                    usage: null,
                    reasoningEffort: null,
                    serviceTier: null,
                    envCredentialVar: null,
                    imageResolutions: [],
                  }),
                  ...reactors.map((reactor, index) =>
                    messageSchema.parse({
                      role: "user",
                      messageId: `message-reaction-${String(index)}`,
                      sender: { type: "user", userId: reactor.userId },
                      message: {
                        kind: "user",
                        content: rawReactionContent({
                          onMessageId: REPLY_MESSAGE_ID,
                          onBlockId: reactor.onBlockId,
                          emoji: reactor.emoji,
                        }),
                        browserAnnotations: [],
                      },
                      timestamp: 4 + index,
                      sessionAnchor: null,
                    }),
                  ),
                ],
              },
            },
          });
        },
      },
      "owner",
      [],
    );
  });
}

/** A bot's conversation showing one bubble of its own, under `chat.subscribe` 1.`minor` (`null`: not negotiated). */
async function botConversation(
  minor: number | null,
  reactors: ReadonlyArray<Reactor>,
  botStamp: string | null,
): Promise<void> {
  renderChatTile();
  await screen.findByText("Host chat content");
  await waitFor(() => {
    expect(__getOpenEpicRegistryForTests().get(EPIC_ID)).not.toBeNull();
  });
  publishBot();
  if (minor !== null) negotiate(minor);
  // A chat this window did not make: what its host says decides.
  act(() => {
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
  });
  emitBotReply(reactors, botStamp);
  await screen.findByText("The bot's bubble text");
}

/** Opens the Detailed view's folded activity, where the bot's reaction call sits. */
async function openActivity(): Promise<void> {
  const toggle = (await screen.findByText("Used 1 tool")).closest("button");
  if (toggle === null) throw new Error("expected the activity group's toggle");
  // The group's open state outlives a test, so open it only when it is shut.
  if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
}

function reactButton(): HTMLElement | null {
  return screen.queryByRole("button", { name: "React" });
}

function sentKinds(): string[] {
  return chatHarness.sent.map((frame) => frame.kind);
}

describe("a bot's bubble under the chat's stream line", () => {
  it("offers no React where the serving host negotiated chat.subscribe 1.52", async () => {
    await botConversation(52, [], null);

    expect(
      screen.queryAllByRole("button", { name: "Reply" }).length,
    ).toBeGreaterThan(0);
    expect(reactButton()).toBeNull();
  });

  it("offers React where the serving host negotiated chat.subscribe 1.53", async () => {
    await botConversation(53, [], null);

    expect(reactButton()).not.toBeNull();
  });

  it("offers no React before the line is negotiated", async () => {
    await botConversation(null, [], null);

    expect(reactButton()).toBeNull();
  });

  it("takes React away when the line drops, and offers it again when it returns", async () => {
    await botConversation(53, [], null);
    expect(reactButton()).not.toBeNull();

    negotiate(52);
    await waitFor(() => {
      expect(reactButton()).toBeNull();
    });

    negotiate(53);
    await waitFor(() => {
      expect(reactButton()).not.toBeNull();
    });
  });

  it("sends a pick at 1.53", async () => {
    await botConversation(53, [], null);

    const before = sentKinds().length;
    fireEvent.pointerDown(reactButton()!, { button: 0, ctrlKey: false });
    const choices = await screen.findAllByTestId("courier-reaction-choice");
    fireEvent.click(choices[0]!);

    await waitFor(() => {
      expect(sentKinds().length).toBeGreaterThan(before);
    });
  });

  it("sends nothing when the line dropped to 1.52 between the offer and the pick", async () => {
    await botConversation(53, [], null);
    fireEvent.pointerDown(reactButton()!, { button: 0, ctrlKey: false });
    const choices = await screen.findAllByTestId("courier-reaction-choice");

    // The line moves with no render in between: a pick already in hand
    // reaches the send with the 1.53 offer still on the screen.
    recordNegotiatedStreamMethodVersions(
      laneHostId(),
      new Map([["chat.subscribe", { major: 1, minor: 52 }]]),
    );
    const before = sentKinds().length;
    fireEvent.click(choices[0]!);

    expect(sentKinds().length).toBe(before);
  });

  it("draws the person's own reaction as a button that removes it at 1.53", async () => {
    await botConversation(53, [reactor("owner-1", "❤️")], null);

    const own = await screen.findByTestId("courier-person-reaction");
    expect(own.tagName).toBe("BUTTON");
    expect(own.getAttribute("aria-label")).toBe(
      "You reacted with heart. Remove",
    );
    expect(screen.queryByTestId("courier-other-reaction")).toBeNull();
  });

  it("draws the person's own reaction as a picture only at 1.52", async () => {
    await botConversation(52, [reactor("owner-1", "❤️")], null);

    const own = await screen.findByTestId("courier-person-reaction");
    expect(own.tagName).not.toBe("BUTTON");
    expect(own.getAttribute("role")).toBe("img");
    expect(own.getAttribute("aria-label")).toBe("You reacted with heart");
    expect(
      screen.queryByRole("button", { name: /^You reacted with / }),
    ).toBeNull();
    expect(screen.queryByTestId("courier-other-reaction")).toBeNull();
  });

  it("takes the reaction back with a clear when the pill is pressed at 1.53", async () => {
    await botConversation(53, [reactor("owner-1", "❤️")], null);
    const before = chatHarness.sent.length;

    fireEvent.click(await screen.findByTestId("courier-person-reaction"));

    await waitFor(() => {
      expect(chatHarness.sent.length).toBeGreaterThan(before);
    });
    expect(JSON.stringify(chatHarness.sent.slice(before))).toContain(
      JSON.stringify(
        personReactionContent({
          onMessageId: REPLY_MESSAGE_ID,
          onBlockId: SEND_BLOCK_ID,
          emoji: null,
        }),
      ),
    );
  });

  it("keeps another person's reaction as theirs", async () => {
    await botConversation(53, [reactor("member-2", "❤️")], null);

    const other = await screen.findByTestId("courier-other-reaction");
    expect(other.getAttribute("aria-label")).toBe("Someone reacted with heart");
    expect(screen.queryByTestId("courier-person-reaction")).toBeNull();
  });

  it("draws nothing for the person's reaction with an emoji outside the six, and names it nowhere", async () => {
    await botConversation(53, [reactor("owner-1", "🦄")], null);

    expect(screen.queryByTestId("courier-person-reaction")).toBeNull();
    expect(screen.queryByTestId("courier-other-reaction")).toBeNull();
    expect(document.body.textContent).not.toContain("🦄");
    expect(
      document.querySelector('[aria-label*="undefined"], [aria-label*="🦄"]'),
    ).toBeNull();
  });

  it("lets a later emoji outside the six hide the person's earlier reaction", async () => {
    await botConversation(
      53,
      [reactor("owner-1", "❤️"), reactor("owner-1", "🦄")],
      null,
    );

    expect(screen.queryByTestId("courier-person-reaction")).toBeNull();
    expect(screen.queryByTestId("courier-other-reaction")).toBeNull();
  });

  it("drops a reaction naming a block that is not a send to the person", async () => {
    await botConversation(
      53,
      [{ userId: "owner-1", emoji: "❤️", onBlockId: "bot-send-missing" }],
      null,
    );

    expect(screen.queryByTestId("courier-person-reaction")).toBeNull();
    expect(screen.queryByTestId("courier-other-reaction")).toBeNull();
  });

  it("draws the bot's reaction in the Detailed view", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    await botConversation(53, [], "👍");
    await openActivity();

    expect(await screen.findByTestId("courier-reaction-line")).not.toBeNull();
  });

  it("draws no Detailed-view line for the bot's emoji outside the six", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    await botConversation(53, [], "🦄");
    await openActivity();

    expect(screen.queryByTestId("courier-reaction-line")).toBeNull();
    expect(document.body.textContent).not.toContain("🦄");
  });
});
