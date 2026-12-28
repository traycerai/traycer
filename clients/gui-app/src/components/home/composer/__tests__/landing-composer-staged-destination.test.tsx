import { it } from "vitest";
import { stagedSend } from "./landing-composer-staged-placement-fixture";

it("stages a second press while the sibling holds the old lock and respects a new pick", ({
  signal,
}) => stagedSend({ beforeCreate: "kept", challenge: "press" }, signal));

it("keeps the chosen sandbox when the refusal reply is lost", ({ signal }) =>
  stagedSend({ beforeCreate: "kept", challenge: "lost" }, signal));
