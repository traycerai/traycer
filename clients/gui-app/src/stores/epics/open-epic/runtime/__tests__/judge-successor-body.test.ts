import { expect, it } from "vitest";
import { canReturnAtPosition } from "../judge-successor-body";

it.each([
  { minor: 1, required: 12, served: 12, ready: false },
  { minor: "unsupported", required: null, served: null, ready: false },
  { minor: "unknown", required: null, served: null, ready: false },
  { minor: 2, required: 12, served: 11, ready: false },
  { minor: 2, required: 12, served: 12, ready: true },
  { minor: 2, required: 12, served: 13, ready: true },
  { minor: 2, required: 12, served: null, ready: true },
  { minor: 2, required: null, served: 11, ready: true },
] as const)(
  "at document minor $minor, the pool return from $required to $served is ready=$ready",
  ({ minor, required, served, ready }) => {
    expect(canReturnAtPosition(minor, required, served)).toBe(ready);
  },
);
