import { describe, expect, it } from "vitest";
import { soundtrackAllowed } from "../config";

// The source tree always bakes "dev", so the gate is driven through the
// function main gates the source and the recorder with.
describe("which desktop builds may play and record the music", () => {
  it.each([
    ["dev", false],
    ["staging", true],
    ["production", false],
    // A value no build is stamped with today: off, not on.
    ["preview", false],
  ])("answers %s with %s", (environment, allowed) => {
    expect(soundtrackAllowed(environment)).toBe(allowed);
  });
});
