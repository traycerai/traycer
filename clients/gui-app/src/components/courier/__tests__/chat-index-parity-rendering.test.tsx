import { describe, expect, it } from "vitest";
import type { ChatFindRequest } from "@traycer/protocol/host/chat-find/schemas";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import { FakeChatServer, FakePartReader } from "@parity/root/at-rest-fake";
import { FIXTURE_CHAT_ID, FIXTURE_TASK_ID } from "@parity/root/chat-fixtures";
import {
  chatIndexSplitMessageFixture,
  chatIndexParityFixture,
  type ChatIndexParityFixture,
} from "@parity/root/index-fixtures";
import {
  AtRestIndexReader,
  atRestViewOf,
  serverRowSource,
} from "@parity/root/at-rest-index";
import { FocusedChatServer } from "@parity/root/focused-chat-server";
import { hostParitySnapshot } from "@parity/root/host-snapshot";
import {
  drawnView,
  PEER_SETS,
  renderedRows,
} from "./support/focused-turn-fixtures";

const findRequest: ChatFindRequest = {
  epicId: FIXTURE_TASK_ID,
  chatId: FIXTURE_CHAT_ID,
  corpus: "transcript",
  query: "continuation-only-needle",
  matchCase: false,
  cursor: null,
  limit: 1,
};

function sourceOf(fixture: ChatIndexParityFixture["fixture"]) {
  return {
    messages: fixture.head.messageShards.flatMap(
      (part) =>
        fixture.parts.get(part.sha256)?.shard.messages.map(({ raw }) => raw) ??
        [],
    ),
    events: fixture.head.eventShards.flatMap(
      (part) =>
        fixture.parts.get(part.sha256)?.shard.events.map(({ raw }) => raw) ??
        [],
    ),
  };
}

async function poolReader(
  fixture: ChatIndexParityFixture["fixture"],
  focusedServer: FocusedChatServer | undefined,
): Promise<AtRestIndexReader> {
  const server = focusedServer ?? new FakeChatServer(fixture);
  const opened = await server.view("viewer", {
    taskId: FIXTURE_TASK_ID,
    chatId: FIXTURE_CHAT_ID,
  });
  if (!opened.ok || opened.body.index === null)
    throw new Error("pool fixture did not open");
  const index = opened.body.index;
  const view = atRestViewOf({
    taskId: FIXTURE_TASK_ID,
    chatId: FIXTURE_CHAT_ID,
    cloud: opened.body.chat,
    partKeyPrefix: opened.body.partKeyPrefix,
    pointer: {
      orderGeneration: index.orderGeneration,
      indexRevision: index.indexRevision,
      rowCount: index.rowCount,
      ...(focusedServer?.pointer.focused === undefined
        ? {}
        : { focused: focusedServer.pointer.focused }),
    },
    builtFromHeadSha256: index.builtFromHeadSha256,
    builtFromHeadJson: index.builtFromHeadJson,
    derived: index.derived,
  });
  if (view === null) throw new Error("pool fixture head did not decode");
  const reader = new AtRestIndexReader(
    serverRowSource(server, () => "viewer", view),
    new FakePartReader(fixture),
    view,
  );
  return focusedServer === undefined
    ? reader
    : reader.forFocused(BOTS_VIEW_RULE_VERSION);
}

describe("pool split-message parity after GUI transcript rendering", () => {
  it("draws split pool records once in order and keeps the original hit id", async () => {
    const { fixture } = chatIndexSplitMessageFixture();
    const source = sourceOf(fixture);
    const host = await hostParitySnapshot(fixture, findRequest, source);
    const hostRange = host.detailedRanges.at(0);
    if (hostRange === undefined)
      throw new Error("host Detailed range is missing");
    const hostBody = hostRange.range;

    const pool = await poolReader(fixture, undefined);
    const poolRange = await pool.readRange(hostRange.request);

    const noPeers = PEER_SETS[0].peers;
    const hostDrawn = drawnView(
      hostBody.messages,
      hostBody.events,
      noPeers,
      null,
    );
    const poolDrawn = drawnView(
      poolRange.messages,
      poolRange.events,
      noPeers,
      null,
    );
    expect(poolDrawn.rows).toEqual(hostDrawn.rows);
    expect(poolDrawn.marks).toEqual(hostDrawn.marks);
    const rendered = renderedRows(poolRange.messages, poolRange.events);
    const assistant = rendered.find((row) => row.turnMessageIds?.includes("m"));
    expect(assistant?.segments.map((segment) => segment.id)).toEqual([
      "split-block-1",
      "split-block-2",
    ]);
    const hostWireBody = hostRange.range as {
      readonly messages: readonly Record<string, unknown>[];
    };
    const joinedHostMessage = hostWireBody.messages.find(
      (message) => message.messageId === "m",
    );
    if (joinedHostMessage === undefined)
      throw new Error("host split message is missing");
    const hostBlocks: readonly unknown[] = Array.isArray(
      joinedHostMessage.blocks,
    )
      ? joinedHostMessage.blocks
      : [];
    const hostBlockField = (field: "blockId" | "text") =>
      hostBlocks.map((block) => {
        if (typeof block !== "object" || block === null || !(field in block))
          throw new Error(`host split block is missing ${field}`);
        const value = (block as Record<string, unknown>)[field];
        if (typeof value !== "string")
          throw new Error(`host split block ${field} is not text`);
        return value;
      });
    expect(hostBlockField("blockId")).toEqual([
      "split-block-1",
      "split-block-2",
    ]);
    expect(hostBlockField("text")).toEqual([
      "first part",
      "continuation-only-needle",
    ]);
    expect(assistant?.persistentMessageId).toBe("m:cont:2");
    expect(assistant?.turnMessageIds).toEqual(["m", "m:cont:2"]);

    // Focused's split-turn stream range is checked in the host/pool suite.
  });

  it("draws actual uncopied Focused payloads like the host's stored copies", async () => {
    for (const id of ["chat3", "chat4", "chat5"] as const) {
      const { fixture, fold } = chatIndexParityFixture(id);
      const query: ChatFindRequest = {
        ...findRequest,
        query: id === "chat4" ? "Short" : "synthetic",
      };
      const host = await hostParitySnapshot(fixture, query, sourceOf(fixture));
      const server = new FocusedChatServer(fixture, fold, 9);
      const pool = await poolReader(fixture, server);
      const peerMap = new Map([
        ["peer-bot-1", "peer-bot-1"],
        ["peer-thread-1", "peer-thread-1"],
      ]);
      const entryByRowId = new Map(
        host.focusedEntries.map((entry) => [entry.skeleton.rowId, entry]),
      );
      const ordinalByRowId = new Map(
        host.focusedRows.map((row, ordinal) => [row.rowId, ordinal]),
      );
      const comparedUnits = new Set<string>();
      for (const [rowId, bodyRange] of host.focusedBodyRanges) {
        const entry = entryByRowId.get(rowId);
        if (entry === undefined || comparedUnits.has(entry.unitKey)) continue;
        comparedUnits.add(entry.unitKey);
        const ordinal = ordinalByRowId.get(rowId);
        if (ordinal === undefined)
          throw new Error(`missing Focused row ${rowId}`);
        const poolRange = await pool.readRange({
          fromOrdinal: ordinal,
          toOrdinal: ordinal,
          maxBytes: 1024 * 1024,
        });
        const hostBody = bodyRange;
        expect(
          drawnView(poolRange.messages, poolRange.events, peerMap, null).rows,
        ).toEqual(
          drawnView(hostBody.messages, hostBody.events, peerMap, null).rows,
        );
        expect(
          drawnView(poolRange.messages, poolRange.events, peerMap, null).marks,
        ).toEqual(
          drawnView(hostBody.messages, hostBody.events, peerMap, null).marks,
        );
      }
    }
  });
});
