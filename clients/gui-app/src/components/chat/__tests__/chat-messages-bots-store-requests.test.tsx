import { act, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { botGreetingMessageId } from "@traycer/protocol/host/courier/constants";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { EPIC_ID } from "./chat-messages-old-history-helpers";
import {
  CHAT_ID,
  doc,
  person,
  reactionRecord,
  sendTurn,
  silentTurn,
  personEntry,
  turnEntry,
  type Opened,
  openStore,
  snapshot,
  skeletonChunk,
  mountOverStore,
  answer,
  requestsSince,
  asksFor,
  startSilentTurn,
  checkSteerSplit,
} from "./chat-messages-bots-store-helpers";

describe("the bots view over the session store", () => {
  it("asks for a send to the person that a turn's transient live copy missed, and draws it once loaded", async () => {
    const opened = openStore(null);
    const callbacks = opened.callbacks();
    callbacks.onConnectionStatus("open", null, null, null);
    callbacks.onWindowedSnapshot(
      snapshot({
        rowCount: 3,
        tailFromOrdinal: 0,
        tail: [person("p-0", 1), person("p-1", 2)],
      }),
    );
    // A turn runs, writes a text and starts a send whose completion never
    // arrives, then ends: the store keeps its live copy, which is silent.
    startSilentTurn(callbacks, "first-send");
    callbacks.onTurnStateChanged({
      kind: "turnStateChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      runStatus: "idle",
      activeTurn: null,
      turnInProgress: false,
      sendWouldQueue: false,
    });
    callbacks.onSkeletonChunk(
      skeletonChunk([
        personEntry("p-0", 1, {}),
        personEntry("p-1", 2, {}),
        turnEntry("first-send", 5, "d-first-send-live"),
      ]),
    );
    expect(
      opened.handle.store
        .getState()
        .transcriptWindow.liveMessages.map((message) => message.messageId),
    ).toEqual(["transient-live-assistant:first-send"]);
    const refresh = mountOverStore(opened, true);

    // A bounded snapshot serves only the silent turn that follows, and a
    // non-echo update advertises the finished send at ordinal 2.
    const mark = opened.requests.length;
    act(() => {
      callbacks.onWindowedSnapshot(
        snapshot({
          rowCount: 4,
          tailFromOrdinal: 3,
          tail: [silentTurn("silent", 8)],
        }),
      );
      callbacks.onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 1,
        rowCount: 4,
        indexRevision: 1,
        changes: [
          { type: "appended", entries: [turnEntry("silent", 8, "d-silent")] },
          {
            type: "updated",
            entries: [
              { ordinal: 2, entry: turnEntry("first-send", 5, "d-first-send") },
            ],
          },
        ],
      });
    });
    await refresh();

    expect(asksFor(opened, mark, 2)).toBe(true);
    const request = requestsSince(opened, mark).findLast(
      (candidate) => candidate.fromOrdinal <= 2 && 2 <= candidate.toOrdinal,
    );
    if (request === undefined) throw new Error("no request for ordinal 2");
    // The host serves what was asked for, of the first three rows.
    const stored: ReadonlyArray<readonly [string, Message]> = [
      ["p-0", person("p-0", 1)],
      ["p-1", person("p-1", 2)],
      ["assistant:first-send", sendTurn("first-send", 5)],
    ];
    const served = stored.slice(
      request.fromOrdinal,
      Math.min(request.toOrdinal, 2) + 1,
    );
    answer(
      opened,
      request,
      served.map(([rowId]) => rowId),
      served.map(([, record]) => record),
    );
    await refresh();

    expect(screen.queryByText("All done.")).not.toBeNull();
    opened.handle.dispose();
  });

  it("keeps a running silent turn undrawn when its body comes back incomplete and the index is then rebuilt", async () => {
    const opened = openStore(null);
    const callbacks = opened.callbacks();
    callbacks.onConnectionStatus("open", null, null, null);
    callbacks.onWindowedSnapshot(
      snapshot({
        rowCount: 2,
        tailFromOrdinal: 0,
        tail: [sendTurn("sent", 1), person("p-1", 2)],
      }),
    );
    callbacks.onSkeletonChunk(
      skeletonChunk([
        turnEntry("sent", 1, "d-sent"),
        personEntry("p-1", 2, {}),
      ]),
    );
    startSilentTurn(callbacks, "running");
    const refresh = mountOverStore(opened, true);
    const greyOrdinalsAfter = async (change: () => void) => {
      act(change);
      await refresh();
      return Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-testid="chat-transcript-placeholder-row"]',
        ),
        (node) => node.dataset.ordinal,
      );
    };
    const indexChanged = (
      indexRevision: number,
      changes: Parameters<ChatStreamCallbacks["onIndexChanged"]>[0]["changes"],
    ): void =>
      callbacks.onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 1,
        rowCount: 3,
        indexRevision,
        changes,
      });

    expect(
      await greyOrdinalsAfter(() =>
        indexChanged(1, [
          {
            type: "appended",
            entries: [turnEntry("running", 5, "d-running-1")],
          },
        ]),
      ),
    ).toEqual([]);
    const request = opened.requests.at(-1);
    if (request === undefined)
      throw new Error("the last row was not asked for");
    expect(request.fromOrdinal).toBe(2);

    const running = ["assistant:running"];
    expect(
      await greyOrdinalsAfter(() =>
        callbacks.onRange({
          kind: "range",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          range: {
            requestId: request.requestId,
            epoch: 1,
            fromOrdinal: 2,
            rowIds: running,
            incompleteRowIds: running,
            messages: [silentTurn("running", 5)],
            events: [],
            rowContext: {},
            reachedStart: false,
            reachedEnd: true,
          },
        }),
      ),
    ).toEqual([]);
    expect(
      await greyOrdinalsAfter(() => indexChanged(2, [{ type: "reindexed" }])),
    ).toEqual([]);
    expect(opened.handle.store.getState().transcriptWindow.invalidated).toBe(
      true,
    );
    opened.handle.dispose();
  });

  checkSteerSplit("late");

  it("does not ask for a person's reaction that is not loaded, and draws nothing for it", async () => {
    const opened = openStore(null);
    const callbacks = opened.callbacks();
    callbacks.onConnectionStatus("open", null, null, null);
    callbacks.onWindowedSnapshot(
      snapshot({
        rowCount: 2,
        tailFromOrdinal: 0,
        tail: [person("p-0", 1), sendTurn("send-1", 3)],
      }),
    );
    callbacks.onSkeletonChunk(
      skeletonChunk([personEntry("p-0", 1, {}), turnEntry("send-1", 3, "d-s")]),
    );
    const refresh = mountOverStore(opened, true);

    // The person reacts to the bot's send; a silent turn follows. Only the
    // silent turn is served, so the reaction at ordinal 2 is not loaded.
    const mark = opened.requests.length;
    act(() => {
      callbacks.onWindowedSnapshot(
        snapshot({
          rowCount: 4,
          tailFromOrdinal: 3,
          tail: [silentTurn("silent", 8)],
        }),
      );
      callbacks.onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 1,
        rowCount: 4,
        indexRevision: 1,
        changes: [
          {
            type: "appended",
            entries: [
              personEntry("m-react", 4, { personReaction: true }),
              turnEntry("silent", 8, "d-silent"),
            ],
          },
        ],
      });
    });
    await refresh();

    // The reaction is a mark, not a row: it keeps no placeholder, so the list
    // never asks for it.
    expect(asksFor(opened, mark, 2)).toBe(false);
    await refresh();

    expect(document.querySelector('[data-message-id="m-react"]')).toBeNull();
    opened.handle.dispose();
  });
});

describe("a new bot's greeting, then a peer's message the bots view hides, then a failed reply", () => {
  const GREETING_ID = botGreetingMessageId(CHAT_ID);

  /** A message an agent sent into the chat. */
  function agentUserMessage(input: {
    readonly messageId: string;
    readonly agentId: string;
    readonly text: string;
    readonly timestamp: number;
  }): Message {
    return {
      role: "user",
      messageId: input.messageId,
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId: input.agentId,
        displayName: input.agentId,
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      message: {
        kind: "agent",
        content: doc(input.text),
        fromAgentId: input.agentId,
        senderTitle: null,
        senderHarnessId: null,
        reply: { expectsReply: false },
      },
      timestamp: input.timestamp,
      sessionAnchor: null,
    };
  }

  function greetingInstruction(): Message {
    return agentUserMessage({
      messageId: GREETING_ID,
      agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
      text: "Greet the person.",
      timestamp: 1,
    });
  }

  function peerMessage(): Message {
    return agentUserMessage({
      messageId: "peer-msg",
      agentId: "peer-agent",
      text: "A peer's message",
      timestamp: 4,
    });
  }

  /** A bot turn with internal prose that ended on a failure. */
  function failedTurn(): Message {
    const base = silentTurn("failed", 6);
    if (base.role !== "assistant") throw new Error("expected an assistant row");
    return {
      ...base,
      blocks: [
        ...base.blocks,
        {
          type: "error",
          blockId: "error-failed",
          status: "completed",
          timestamp: 7,
          message: "provider blew up",
          recoverable: false,
          code: null,
          failure: null,
        },
      ],
    };
  }

  function agentEntry(rowId: string, createdAt: number): RowSkeletonEntry {
    return personEntry(rowId, createdAt, { sentByAgent: true });
  }

  /** The greeting and its successful turn are loaded and drawn. */
  function openGreeted(): { opened: Opened; refresh: () => Promise<void> } {
    const opened = openStore(null);
    const callbacks = opened.callbacks();
    callbacks.onConnectionStatus("open", null, null, null);
    callbacks.onWindowedSnapshot(
      snapshot({
        rowCount: 2,
        tailFromOrdinal: 0,
        tail: [greetingInstruction(), sendTurn("greeted", 3)],
      }),
    );
    callbacks.onSkeletonChunk(
      skeletonChunk([
        agentEntry(GREETING_ID, 1),
        turnEntry("greeted", 3, "d-greeted"),
      ]),
    );
    return { opened, refresh: mountOverStore(opened, true) };
  }

  /** A same-epoch snapshot whose tail holds only the failed turn at ordinal
   *  3, and the whole index: ordinal 2, the peer's message, stays cold. */
  function refreshWithOnlyTheFailedTurn(opened: Opened): void {
    const callbacks = opened.callbacks();
    act(() => {
      callbacks.onWindowedSnapshot(
        snapshot({
          rowCount: 4,
          tailFromOrdinal: 3,
          tail: [failedTurn()],
        }),
      );
      callbacks.onSkeletonChunk(
        skeletonChunk([
          agentEntry(GREETING_ID, 1),
          turnEntry("greeted", 3, "d-greeted"),
          agentEntry("peer-msg", 4),
          turnEntry("failed", 6, "d-failed"),
        ]),
      );
    });
  }

  async function expectPeerRowLoadsAndErrorShows(
    opened: Opened,
    refresh: () => Promise<void>,
    mark: number,
  ): Promise<void> {
    await refresh();
    // Until the peer's message loads, the failure reads as the greeting's.
    expect(screen.queryByText("The bot couldn't reply.")).toBeNull();
    expect(asksFor(opened, mark, 2)).toBe(true);
    const request = requestsSince(opened, mark).findLast(
      (candidate) => candidate.fromOrdinal <= 2 && 2 <= candidate.toOrdinal,
    );
    if (request === undefined) throw new Error("no request for ordinal 2");
    const stored: ReadonlyArray<readonly [string, Message]> = [
      [GREETING_ID, greetingInstruction()],
      ["assistant:greeted", sendTurn("greeted", 3)],
      ["peer-msg", peerMessage()],
    ];
    const served = stored.slice(
      request.fromOrdinal,
      Math.min(request.toOrdinal, 2) + 1,
    );
    answer(
      opened,
      request,
      served.map(([rowId]) => rowId),
      served.map(([, record]) => record),
    );
    await refresh();

    // The error is the failed turn's own, not the greeting's: it shows, and
    // the peer's message that told the two apart is not drawn itself.
    expect(screen.queryByText("The bot couldn't reply.")).not.toBeNull();
    expect(document.querySelector('[data-message-id="peer-msg"]')).toBeNull();
  }

  it("asks for the peer's message after a plain refresh, so the failed reply shows", async () => {
    const { opened, refresh } = openGreeted();
    const mark = opened.requests.length;

    refreshWithOnlyTheFailedTurn(opened);

    await expectPeerRowLoadsAndErrorShows(opened, refresh, mark);
    opened.handle.dispose();
  });

  it("asks for it after the stream drops and resumes, so the failed reply shows", async () => {
    const { opened, refresh } = openGreeted();
    const mark = opened.requests.length;

    act(() => {
      opened.callbacks().onConnectionStatus("reconnecting", null, null, null);
    });
    act(() => {
      opened.callbacks().onConnectionStatus("open", null, null, null);
    });
    refreshWithOnlyTheFailedTurn(opened);

    await expectPeerRowLoadsAndErrorShows(opened, refresh, mark);
    opened.handle.dispose();
  });

  describe("then the person's reaction to the greeting, then a failed reply", () => {
    const REACTION_ID = "m-react";

    function reactionEntry(): RowSkeletonEntry {
      return personEntry(REACTION_ID, 4, { personReaction: true });
    }

    const EMOJI = [
      ["a reaction", "👍"],
      ["a clear", null],
    ] as const;

    it.each(EMOJI)(
      "draws the failed reply when %s is loaded",
      async (_name, emoji) => {
        const opened = openStore(null);
        const callbacks = opened.callbacks();
        callbacks.onConnectionStatus("open", null, null, null);
        callbacks.onWindowedSnapshot(
          snapshot({
            rowCount: 4,
            tailFromOrdinal: 0,
            tail: [
              greetingInstruction(),
              sendTurn("greeted", 3),
              reactionRecord(REACTION_ID, emoji, 4),
              failedTurn(),
            ],
          }),
        );
        callbacks.onSkeletonChunk(
          skeletonChunk([
            agentEntry(GREETING_ID, 1),
            turnEntry("greeted", 3, "d-greeted"),
            reactionEntry(),
            turnEntry("failed", 6, "d-failed"),
          ]),
        );
        const refresh = mountOverStore(opened, true);
        await refresh();

        // The reaction ended the greeting's turn: the error is the failed
        // turn's own, and the reaction itself is not drawn.
        expect(screen.queryByText("The bot couldn't reply.")).not.toBeNull();
        expect(
          document.querySelector(`[data-message-id="${REACTION_ID}"]`),
        ).toBeNull();
        opened.handle.dispose();
      },
    );

    it.each(EMOJI)(
      "loads %s known by its entry only, and then draws the failed reply",
      async (_name, emoji) => {
        const { opened, refresh } = openGreeted();
        const mark = opened.requests.length;
        const callbacks = opened.callbacks();
        act(() => {
          callbacks.onWindowedSnapshot(
            snapshot({
              rowCount: 4,
              tailFromOrdinal: 3,
              tail: [failedTurn()],
            }),
          );
          callbacks.onSkeletonChunk(
            skeletonChunk([
              agentEntry(GREETING_ID, 1),
              turnEntry("greeted", 3, "d-greeted"),
              reactionEntry(),
              turnEntry("failed", 6, "d-failed"),
            ]),
          );
        });
        await refresh();

        // Until the reaction loads, the failure reads as the greeting's.
        expect(screen.queryByText("The bot couldn't reply.")).toBeNull();
        expect(asksFor(opened, mark, 2)).toBe(true);
        const request = requestsSince(opened, mark).findLast(
          (candidate) => candidate.fromOrdinal <= 2 && 2 <= candidate.toOrdinal,
        );
        if (request === undefined) throw new Error("no request for ordinal 2");
        const stored: ReadonlyArray<readonly [string, Message]> = [
          [GREETING_ID, greetingInstruction()],
          ["assistant:greeted", sendTurn("greeted", 3)],
          [REACTION_ID, reactionRecord(REACTION_ID, emoji, 4)],
        ];
        const served = stored.slice(
          request.fromOrdinal,
          Math.min(request.toOrdinal, 2) + 1,
        );
        answer(
          opened,
          request,
          served.map(([rowId]) => rowId),
          served.map(([, record]) => record),
        );
        await refresh();

        expect(screen.queryByText("The bot couldn't reply.")).not.toBeNull();
        expect(
          document.querySelector(`[data-message-id="${REACTION_ID}"]`),
        ).toBeNull();
        opened.handle.dispose();
      },
    );
  });
});
