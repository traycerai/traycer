import { it } from "vitest";
import { stagedSend } from "./landing-composer-staged-placement-fixture";
// Transform the composer during collection. Each case still resets modules
// and loads its own stores after installing the desktop bridge.
import "./landing-composer-real-actions-harness-core";

it("does not ask about siblings on an ordinary computer Send", ({ signal }) =>
  stagedSend({ sibling: "ordinary" }, signal));
