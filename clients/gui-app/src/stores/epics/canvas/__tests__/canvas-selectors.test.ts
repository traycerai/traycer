import { describe, expect, it } from "vitest";
import {
  isTileRefRecordLive,
  type TileRefLivenessCheck,
} from "@/stores/epics/canvas/canvas-selectors";
import {
  chatRemovalFact,
  chatRemovalSubjectOfTile,
  NO_CHAT_REMOVAL_FACTS,
} from "@/lib/chats/chat-removal-fact";
import { TILE_KIND_BLANK } from "@/stores/epics/canvas/tile-kinds";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

function specTile(id: string): EpicCanvasTileRef {
  return {
    id,
    instanceId: `inst-${id}`,
    type: "spec",
    name: id,
    hostId: "test-host",
  };
}

function blankTile(id: string): EpicCanvasTileRef {
  return {
    id,
    instanceId: `inst-${id}`,
    type: TILE_KIND_BLANK,
    name: "New tab",
    hostId: "test-host",
  };
}

function chatTile(id: string, hostId: string): EpicCanvasTileRef {
  return {
    id,
    instanceId: `inst-${id}`,
    type: "chat",
    name: id,
    hostId,
  };
}

function liveness(
  overrides: Partial<TileRefLivenessCheck>,
): TileRefLivenessCheck {
  return {
    hasLiveRecord: () => false,
    chatRemoval: () => "absent",
    ...overrides,
  };
}

describe("isTileRefRecordLive", () => {
  it("is always live for a non-record-backed kind (blank tile)", () => {
    expect(
      isTileRefRecordLive(blankTile("b1"), new Set(), liveness({}), null),
    ).toBe(true);
  });

  it("is live when a record-backed kind is still present per hasLiveRecord", () => {
    expect(
      isTileRefRecordLive(
        specTile("art-1"),
        new Set(),
        liveness({ hasLiveRecord: (id) => id === "art-1" }),
        null,
      ),
    ).toBe(true);
  });

  it("is dead when a record-backed kind is absent per hasLiveRecord", () => {
    expect(
      isTileRefRecordLive(specTile("art-1"), new Set(), liveness({}), null),
    ).toBe(false);
  });

  it("exempts a CHAT ref bound to another host from projection policing", () => {
    // A reachable owner's chat opened live from the unified sidebar has no
    // record in THIS device's projection - chat records are host-
    // authoritative. Reaping it made the sidebar click a silent no-op
    // (caught in the two-slot live check, 2026-08-08).
    expect(
      isTileRefRecordLive(
        chatTile("chat-remote", "host-b"),
        new Set(),
        liveness({}),
        "host-a",
      ),
    ).toBe(true);
  });

  it("still polices a CHAT ref bound to the projection's own host", () => {
    expect(
      isTileRefRecordLive(
        chatTile("chat-local", "host-a"),
        new Set(),
        liveness({}),
        "host-a",
      ),
    ).toBe(false);
  });

  it("keeps a same-host CHAT live while nothing says it was removed", () => {
    expect(
      isTileRefRecordLive(
        chatTile("chat-local-unanswered", "host-a"),
        new Set(),
        liveness({ chatRemoval: () => null }),
        "host-a",
      ),
    ).toBe(true);
  });

  it("keeps a CHAT live while the projection host identity is unresolved", () => {
    expect(
      isTileRefRecordLive(
        chatTile("chat-host-unresolved", "host-a"),
        new Set(),
        liveness({}),
        null,
      ),
    ).toBe(true);
  });

  it("still polices a cross-host ARTIFACT ref - artifact records are doc-shared", () => {
    const ref: EpicCanvasTileRef = {
      id: "art-x",
      instanceId: "inst-art-x",
      type: "spec",
      name: "art-x",
      hostId: "host-b",
    };
    expect(isTileRefRecordLive(ref, new Set(), liveness({}), "host-a")).toBe(
      false,
    );
  });

  it("is live while still within the optimistic-create window, even if hasLiveRecord says no", () => {
    expect(
      isTileRefRecordLive(
        specTile("art-pending"),
        new Set(["art-pending"]),
        liveness({}),
        null,
      ),
    ).toBe(true);
  });

  it("stays dead for a same-host CHAT ref that is with no local record that is reported removed", () => {
    expect(
      isTileRefRecordLive(
        chatTile("chat-local-gone", "host-a"),
        new Set(),
        liveness({}),
        "host-a",
      ),
    ).toBe(false);
  });

  it("never asks about removal for a non-chat ref, whatever a fact says of its id", () => {
    const asked: string[] = [];
    expect(
      isTileRefRecordLive(
        specTile("art-1"),
        new Set(),
        liveness({
          hasLiveRecord: (id) => id === "art-1",
          chatRemoval: (ref) => {
            asked.push(ref.id);
            return "deleted";
          },
        }),
        "host-a",
      ),
    ).toBe(true);
    expect(asked).toEqual([]);
  });

  it("keeps a same-host CHAT with no local record live while a cloud row keeps it, through the real removal fact", () => {
    const chatRemoval: TileRefLivenessCheck["chatRemoval"] = (ref) =>
      chatRemovalFact(
        { ...NO_CHAT_REMOVAL_FACTS, chatRecordListAuthoritative: true },
        chatRemovalSubjectOfTile(ref, null),
        {
          answered: true,
          known: ref.id === "chat-cloud-known",
          authorized: true,
        },
      );
    const check = liveness({ chatRemoval });

    expect(
      isTileRefRecordLive(
        chatTile("chat-cloud-known", "host-a"),
        new Set(),
        check,
        "host-a",
      ),
    ).toBe(true);
    expect(
      isTileRefRecordLive(
        chatTile("chat-not-listed", "host-a"),
        new Set(),
        check,
        "host-a",
      ),
    ).toBe(false);
  });

  it("is dead for a chat bound to another host on an own delete, and live on a retraction", () => {
    const factFor = (fact: "deleted" | "ownDelete" | "revoked") =>
      liveness({ chatRemoval: () => fact });
    const remote = chatTile("chat-remote-fact", "host-b");

    expect(
      isTileRefRecordLive(remote, new Set(), factFor("ownDelete"), "host-a"),
    ).toBe(false);
    expect(
      isTileRefRecordLive(remote, new Set(), factFor("deleted"), "host-a"),
    ).toBe(true);
    expect(
      isTileRefRecordLive(remote, new Set(), factFor("revoked"), "host-a"),
    ).toBe(true);
  });

  it("is dead for a non-chat ref with no record, however the chat removal answers", () => {
    expect(
      isTileRefRecordLive(
        specTile("art-1"),
        new Set(),
        liveness({ chatRemoval: () => null }),
        "host-a",
      ),
    ).toBe(false);
  });
});
