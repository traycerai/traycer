/**
 * A chip for an agent whose tile is open in the visible header but shows no
 * current baseline (loading, reconnecting, or not mounted) selects that tile at
 * once, and judges what it then shows against the agent the chip named.
 */
import {
  INSTANCE,
  MISMATCH,
  OTHER_OWNER,
  OWNER,
  baselineArrives,
  clickToPendingTile,
  expectNothingOpenedOrFiled,
  listAs,
  mountHiddenTile,
  selectedTargetInstance,
  showSpec,
  tile,
} from "./agent-reference-chip-loading-tile-harness";
import { act, screen } from "@testing-library/react";

import { describe, expect, it } from "vitest";

describe("a chip for an agent whose tile in the visible header has no current baseline", () => {
  it("says it is a different agent when the same owner's chat is now listed under another public id", async () => {
    const { chip, handle, stream } = await mountHiddenTile({
      state: "loading",
      behind: "pane",
    });
    await clickToPendingTile(chip);

    listAs(handle, "9f9f9f9f-8888-4777-8666-555544443333");
    await baselineArrives(stream, OWNER);

    expect(await screen.findByText(MISMATCH)).toBeDefined();
    expectNothingOpenedOrFiled();
  });

  it("says it is a different agent when the public id changes after a matching baseline, on the tile still selected", async () => {
    const { chip, handle, stream } = await mountHiddenTile({
      state: "loading",
      behind: "pane",
    });
    await clickToPendingTile(chip);
    await baselineArrives(stream, OWNER);
    expect(screen.queryByText(MISMATCH)).toBeNull();

    listAs(handle, "9f9f9f9f-8888-4777-8666-555544443333");

    expect(await screen.findByText(MISMATCH)).toBeDefined();
    expect(selectedTargetInstance()).toBe(INSTANCE);
    expectNothingOpenedOrFiled();
  });

  it("says nothing when the same owner's chat has no public id listed", async () => {
    const { chip, handle, stream } = await mountHiddenTile({
      state: "loading",
      behind: "pane",
    });
    await clickToPendingTile(chip);

    listAs(handle, null);
    await baselineArrives(stream, OWNER);

    expect(screen.queryByText(MISMATCH)).toBeNull();
    expectNothingOpenedOrFiled();
  });

  it("drops the click once the person has moved to another tile: a later mismatch says nothing", async () => {
    const { chip, stream } = await mountHiddenTile({
      state: "loading",
      behind: "pane",
    });
    await clickToPendingTile(chip);

    showSpec();
    act(tile);
    await baselineArrives(stream, OTHER_OWNER);

    expect(screen.queryByText(MISMATCH)).toBeNull();
  });
});
