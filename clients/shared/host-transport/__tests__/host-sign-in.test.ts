import { describe, expect, it } from "vitest";
import { readHostSignIn } from "../host-sign-in";

describe("readHostSignIn", () => {
  it.each([
    ["active", false, true],
    ["active", true, true],
    ["needs-reauth", false, false],
    // The app hands this host a new sign-in.
    ["needs-reauth", true, null],
    // A computer passes through it at every start and every sign-in.
    ["missing", false, null],
    ["missing", true, null],
    ["team-unavailable", false, null],
  ] as const)(
    "reads %s, provisioned here: %s, as %s",
    (state, can, expected) => {
      expect(readHostSignIn(state, can)).toBe(expected);
    },
  );
});
