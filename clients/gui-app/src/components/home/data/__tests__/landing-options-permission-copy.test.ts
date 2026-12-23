import { describe, expect, it } from "vitest";
import { ShieldCheck, ShieldOff } from "lucide-react";
import {
  AUTO_MID_TURN_NOTICE,
  PERMISSION_MODE_DETAILS,
  PERMISSION_OPTIONS,
  PERMISSION_PICKER_OPTIONS,
} from "@/components/home/data/landing-options";

describe("PERMISSION_OPTIONS - labels, descriptions and icons", () => {
  it("pairs each selectable mode, in safety order, with its label, one-line description and icon", () => {
    expect(PERMISSION_OPTIONS).toEqual([
      {
        id: "auto",
        label: "Auto",
        description: "Runs routine commands. Asks you about risky ones.",
        icon: ShieldCheck,
      },
      {
        id: "full_access",
        label: "Full access",
        description:
          "Runs everything without asking, including deletes and pushes.",
        icon: ShieldOff,
      },
    ]);
  });
});

describe("PERMISSION_PICKER_OPTIONS - presentation order", () => {
  it("puts Experimental Auto last, independent of PERMISSION_OPTIONS' safety order", () => {
    expect(PERMISSION_PICKER_OPTIONS.map((option) => option.id)).toEqual([
      "full_access",
      "auto",
    ]);
  });

  it("carries the exact same option objects PERMISSION_OPTIONS does, only reordered", () => {
    expect(new Set(PERMISSION_PICKER_OPTIONS)).toEqual(
      new Set(PERMISSION_OPTIONS),
    );
  });
});

describe("AUTO_MID_TURN_NOTICE", () => {
  it("is the exact sentence", () => {
    expect(AUTO_MID_TURN_NOTICE).toBe(
      "Switches now. Anything already waiting still asks you.",
    );
  });
});

describe("PERMISSION_MODE_DETAILS", () => {
  // "Risky commands ask you" is the EXCEPTION to the judge item, never a list
  // member: the Modes tab renders every member under "runs without asking",
  // and a member that says the opposite reads as a contradiction.
  it("lists auto's two items, with the risky-command exception on the judge item", () => {
    expect(PERMISSION_MODE_DETAILS.auto).toEqual({
      runsWithoutAsking: [
        { text: "Reads, searches, edits", exception: null },
        {
          text: "Commands the judge approves",
          exception: "risky ones still ask you",
        },
      ],
    });
  });

  it("never lists an item that says it asks, under any mode", () => {
    for (const details of Object.values(PERMISSION_MODE_DETAILS)) {
      for (const item of details.runsWithoutAsking) {
        expect(item.text).not.toMatch(/\bask/iu);
      }
    }
  });

  it("lists full_access's single item verbatim", () => {
    expect(PERMISSION_MODE_DETAILS.full_access).toEqual({
      runsWithoutAsking: [
        { text: "Reads, searches, edits", exception: null },
        { text: "Every command, with no review", exception: null },
      ],
    });
  });
});
