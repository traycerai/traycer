import { describe, expect, it } from "vitest";
import { viewEyeRoomy } from "@/components/courier/view-eye-room";

describe("viewEyeRoomy", () => {
  it("requires 16 px of free space before becoming roomy", () => {
    expect(viewEyeRoomy({ free: 15, roomyBefore: false })).toBe(false);
    expect(viewEyeRoomy({ free: 16, roomyBefore: false })).toBe(true);
  });

  it("stays roomy down to 4 px once roomy, and drops below 4 px", () => {
    expect(viewEyeRoomy({ free: 4, roomyBefore: true })).toBe(true);
    expect(viewEyeRoomy({ free: 3, roomyBefore: true })).toBe(false);
  });

  it("stays not roomy across the 4..15 px hysteresis band when previously closed", () => {
    expect(viewEyeRoomy({ free: 4, roomyBefore: false })).toBe(false);
    expect(viewEyeRoomy({ free: 10, roomyBefore: false })).toBe(false);
  });
});
