import { it } from "vitest";
import { stagedSend } from "./landing-composer-staged-placement-fixture";

it("does not point to a retired draft when the second check proves delivery", ({
  signal,
}) => stagedSend({ beforeCreate: "kept", challenge: "retired" }, signal));
