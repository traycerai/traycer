import { it } from "vitest";
import { stagedSend } from "./landing-composer-staged-placement-fixture";
// Transform the composer during collection. Each case still resets modules
// and loads its own stores after installing the desktop bridge.
import "./landing-composer-real-actions-harness-core";

it("keeps the sibling edit if it arrives after preflight", ({ signal }) =>
  stagedSend({ sibling: "late" }, signal));
