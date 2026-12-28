import { it } from "vitest";
import { stagedSend } from "./landing-composer-staged-placement-fixture";

it("keeps the unconfirmed send if a conflicting window opens after preflight", ({
  signal,
}) => stagedSend({ sibling: "late" }, signal));
it("still sends when main cannot answer the preflight", ({ signal }) =>
  stagedSend({ sibling: "unavailable" }, signal));
