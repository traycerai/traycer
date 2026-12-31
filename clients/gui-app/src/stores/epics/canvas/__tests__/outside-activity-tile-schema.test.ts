import { describe, expect, it } from "vitest";
import {
  parseTileRef,
  serializeTileRef,
} from "@/stores/epics/canvas/tile-schema";
import { makeOutsideActivityTileRef } from "@/stores/epics/canvas/tile-schema/outside-activity-tile";
import type { OutsideActivityFilter } from "@/stores/epics/canvas/types";

const FILTER: OutsideActivityFilter = "failed";

const TILE = {
  epicId: "epic-a",
  chatId: "bot-a",
  hostId: "host-a",
  ownerUserId: "viewer-a",
  courier: true,
  lineId: "line-a",
  day: 0,
  place: null,
  name: "Slack",
  filter: FILTER,
};

describe("outside activity tile schema", () => {
  it("scopes the stable tile id to its epic, host, chat, owner and line", () => {
    const first = makeOutsideActivityTileRef(TILE);
    const sameActivity = makeOutsideActivityTileRef({
      ...TILE,
      name: "Renamed",
    });

    expect(first.id).toBe(sameActivity.id);
    expect(
      makeOutsideActivityTileRef({ ...TILE, epicId: "epic-b" }).id,
    ).not.toBe(first.id);
    expect(
      makeOutsideActivityTileRef({ ...TILE, hostId: "host-b" }).id,
    ).not.toBe(first.id);
    expect(
      makeOutsideActivityTileRef({ ...TILE, chatId: "bot-b" }).id,
    ).not.toBe(first.id);
    expect(
      makeOutsideActivityTileRef({ ...TILE, ownerUserId: "viewer-b" }).id,
    ).not.toBe(first.id);
    expect(
      makeOutsideActivityTileRef({ ...TILE, lineId: "line-b" }).id,
    ).not.toBe(first.id);
  });

  it("omits an absent owner from the saved tab and restores the same activity", () => {
    const ref = makeOutsideActivityTileRef({ ...TILE, ownerUserId: undefined });
    const saved = serializeTileRef(ref);
    expect(saved).not.toHaveProperty("ownerUserId");
    expect(parseTileRef(saved)).toEqual(ref);
  });

  it.each(["answered", "unanswered"])(
    "restores a retired %s tab with all messages",
    (filter) => {
      const ref = makeOutsideActivityTileRef(TILE);
      expect(parseTileRef({ ...ref, filter })).toEqual({
        ...ref,
        filter: "all",
      });
    },
  );

  it("round trips the saved filter and chat view through the registered schema", () => {
    const ref = makeOutsideActivityTileRef(TILE);

    expect(parseTileRef(serializeTileRef(ref))).toEqual(ref);
    expect(parseTileRef({ ...ref, id: "foreign-id" })).toMatchObject({
      id: ref.id,
      filter: "failed",
      ownerUserId: "viewer-a",
      courier: true,
    });
  });
});
