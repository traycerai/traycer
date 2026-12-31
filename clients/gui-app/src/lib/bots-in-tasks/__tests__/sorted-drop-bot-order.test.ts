import { describe, expect, it } from "vitest";
import {
  ownBotRankKey,
  sortedDropBotOrder,
  teammateBotRankKey,
} from "@/lib/bots-in-tasks/bot-order";

const A = ownBotRankKey("a");
const B = ownBotRankKey("b");
const C = ownBotRankKey("c");
const TEAM = teammateBotRankKey("team");
// A teammate's chat sharing an own chat's id is another key.
const TEAM_A = teammateBotRankKey("a");

/** A sorted list, drawn in another order than the saved one. */
const SHOWN = [A, TEAM, B, TEAM_A, C];

describe("sortedDropBotOrder", () => {
  it("saves the list as drawn with the dragged bot at its new place", () => {
    expect(
      sortedDropBotOrder({
        entries: [C, B, A],
        shown: SHOWN,
        moved: C,
        before: TEAM,
      }),
    ).toEqual([A, C, TEAM, B, TEAM_A]);
  });

  it("puts a bot dropped at the end last among the drawn", () => {
    expect(
      sortedDropBotOrder({
        entries: [],
        shown: SHOWN,
        moved: TEAM,
        before: null,
      }),
    ).toEqual([A, B, TEAM_A, C, TEAM]);
  });

  it("keeps the saved keys the list does not draw, after it, in saved order", () => {
    const gone = ownBotRankKey("gone");
    const theirsGone = teammateBotRankKey("gone");
    expect(
      sortedDropBotOrder({
        entries: [theirsGone, C, gone, A],
        shown: SHOWN,
        moved: B,
        before: A,
      }),
    ).toEqual([B, A, TEAM, TEAM_A, C, theirsGone, gone]);
  });

  // The saved order differs from the drawn one in every case, so a save here
  // would rewrite it with nothing moved.
  it.each([
    ["before itself", TEAM, TEAM],
    ["before the bot already under it", TEAM, B],
    ["last, already last", C, null],
    ["a bot the list does not draw", ownBotRankKey("gone"), A],
    ["before a bot the list does not draw", A, ownBotRankKey("gone")],
  ])("saves nothing for a drop %s", (_name, moved, before) => {
    expect(
      sortedDropBotOrder({
        entries: [C, B, A],
        shown: SHOWN,
        moved,
        before,
      }),
    ).toBeNull();
  });
});
