import { it } from "vitest";
import { stagedSend } from "./landing-composer-staged-placement-fixture";
// Transform the composer during collection. Each case still resets modules
// and loads its own stores after installing the desktop bridge.
import "./landing-composer-real-actions-harness-core";

it.for(["different", "equal"] as const)(
  "keeps the draft, split and destination when a sibling has %s text",
  (sibling, { signal }) => stagedSend({ sibling }, signal),
);
