import { it } from "vitest";
import { stagedSend } from "./landing-composer-staged-placement-fixture";

it("still sends past a closed mirror", ({ signal }) =>
  stagedSend({ sibling: "mirror" }, signal));
it("does not ask about siblings on an ordinary computer Send", ({ signal }) =>
  stagedSend({ sibling: "ordinary" }, signal));
