import { describe, expect, it } from "vitest";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import { createArmRowIndex } from "../compose-comm-graph-events";
import { mergeHeldRanges } from "../held-feed-merge";
import { at, paged } from "./held-stretch-fixture";

function armEvent(
  eventId: string,
  capturedAt: number,
): HostCommunicationGraphCloudFeedEvent {
  return {
    eventId,
    originHostId: "host-2",
    originSequence: 1,
    ingestVersion: 1,
    kind: "a2a_message",
    capturedAt,
    senderAgentId: null,
    receiverAgentId: null,
    responseId: null,
    inReplyTo: null,
    expectReply: null,
    messageText: eventId,
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    historicalUpload: false,
    peerEpicId: null,
  };
}

describe("team arm rows in the person window", () => {
  it("includes only the covered arm rows once, with the arm’s original details", () => {
    const arms = createArmRowIndex()(
      [
        armEvent("e", 50),
        armEvent("b", 20),
        armEvent("c", 30),
        armEvent("a", 10),
      ],
      "environment-1",
    );
    const merged = mergeHeldRanges([
      {
        rows: [paged("b", 20, 1), paged("d", 40, 2)],
        older: { kind: "more", from: at(20, "b") },
        newer: { kind: "more", from: at(40, "d") },
      },
      { rows: arms, older: { kind: "end" }, newer: { kind: "end" } },
    ]);

    expect(merged.rows.map(({ eventId }) => eventId)).toEqual(["b", "c", "d"]);
    expect(merged.rows[1]).toMatchObject({
      hostId: "host-2",
      environmentId: "environment-1",
      timestamp: 30,
      messageText: "c",
    });
    expect(merged.older).toEqual({ kind: "more", from: at(20, "b") });
    expect(merged.newer).toEqual({ kind: "more", from: at(40, "d") });
  });
});
