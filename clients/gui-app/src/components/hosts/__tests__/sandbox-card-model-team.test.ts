import { describe, expect, it } from "vitest";
import {
  sandboxCardShowsCostView,
  sandboxPodRoomLine,
} from "@/components/hosts/sandbox-card-model";

describe("sandboxPodRoomLine", () => {
  it("counts the room left and the live shells", () => {
    expect(sandboxPodRoomLine(3, 2)).toBe(
      "Room for 3 more shells · 2 live shells",
    );
  });

  it("uses singulars for one", () => {
    expect(sandboxPodRoomLine(1, 1)).toBe(
      "Room for 1 more shell · 1 live shell",
    );
  });

  it("says there is no room when the headroom is zero", () => {
    expect(sandboxPodRoomLine(0, 4)).toBe(
      "No room for another shell · 4 live shells",
    );
  });

  it("says there are no live shells when there are none", () => {
    expect(sandboxPodRoomLine(4, 0)).toBe(
      "Room for 4 more shells · no live shells",
    );
  });
});

describe("sandboxCardShowsCostView", () => {
  it("hides the cost view on a team-owned card, pods included", () => {
    expect(sandboxCardShowsCostView(true)).toBe(false);
  });

  it("shows the cost view on a personal card", () => {
    expect(sandboxCardShowsCostView(false)).toBe(true);
  });
});
