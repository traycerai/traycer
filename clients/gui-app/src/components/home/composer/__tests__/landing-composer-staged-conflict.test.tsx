import { it } from "vitest";
import { stagedSend } from "./landing-composer-staged-placement-fixture";

it.for(["different", "equal"] as const)(
  "keeps the draft, split and destination when a sibling has %s text",
  (sibling, { signal }) => stagedSend({ sibling }, signal),
);
