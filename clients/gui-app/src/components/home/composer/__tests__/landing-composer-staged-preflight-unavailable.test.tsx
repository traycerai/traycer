import { it } from "vitest";
import { stagedSend } from "./landing-composer-staged-placement-fixture";
// Transform the composer during collection. Each case still resets modules
// and loads its own stores after installing the desktop bridge.
import "./landing-composer-real-actions-harness-core";

it("still sends when main cannot answer the preflight", ({ signal }) =>
  stagedSend({ sibling: "unavailable" }, signal));
