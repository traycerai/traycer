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
  mountHiddenTile,
  selectedTargetInstance,
} from "./agent-reference-chip-loading-tile-harness";
import { screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";

describe("a chip for an agent whose tile in the visible header has no current baseline", () => {
  it.each(["loading", "reconnecting"] as const)(
    "selects the %s tile at once, opening and filing nothing, and says nothing when the baseline matches",
    async (state) => {
      const toastError = vi.spyOn(toast, "error");
      const { chip, stream } = await mountHiddenTile({
        state,
        behind: "pane",
      });

      await clickToPendingTile(chip);
      expectNothingOpenedOrFiled();
      expect(screen.queryByText(MISMATCH)).toBeNull();

      await baselineArrives(stream, OWNER);

      expectNothingOpenedOrFiled();
      expect(screen.queryByText(MISMATCH)).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    },
  );

  it.each(["loading", "reconnecting"] as const)(
    "says in the %s tile that it is a different agent when the baseline shows another owner",
    async (state) => {
      const { chip, stream } = await mountHiddenTile({
        state,
        behind: "pane",
      });
      await clickToPendingTile(chip);

      await baselineArrives(stream, OTHER_OWNER);

      expect(await screen.findByText(MISMATCH)).toBeDefined();
      expect(selectedTargetInstance()).toBe(INSTANCE);
      expectNothingOpenedOrFiled();
    },
  );
});

describe("a chip for an agent whose tile is open in the visible header but was not shown since the app started", () => {
  it.each([
    ["says nothing when it shows the agent", OWNER, 0],
    ["says there that it is a different agent when it is", OTHER_OWNER, 1],
  ] as const)(
    "selects that tile, opening and filing nothing, and %s",
    async (_title, shown, notices) => {
      const toastError = vi.spyOn(toast, "error");
      const { chip, chatStreams } = await mountHiddenTile({
        state: "unmounted",
        behind: "pane",
      });
      expect(chatStreams).toEqual([]);

      await clickToPendingTile(chip);
      await waitFor(() => expect(chatStreams).toHaveLength(1));
      await baselineArrives(chatStreams[0], shown);

      expect(screen.queryAllByText(MISMATCH)).toHaveLength(notices);
      expectNothingOpenedOrFiled();
      expect(toastError).not.toHaveBeenCalled();
    },
  );
});
