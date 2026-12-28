import { it } from "vitest";
import { stagedSend } from "./landing-composer-staged-placement-fixture";

it("returns the sending side of a split to its draft", ({ signal }) =>
  stagedSend({ beforeCreate: "kept", challenge: "split" }, signal));

it("returns the right draft without taking focus from the left side", ({
  signal,
}) => stagedSend({ beforeCreate: "kept", challenge: "peer" }, signal));
