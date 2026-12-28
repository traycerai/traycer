import { it } from "vitest";
import { stagedSend } from "./landing-composer-staged-placement-fixture";

it("reopens the saved draft instead of leaving a task tab when main refuses removal", ({
  signal,
}) => stagedSend({ beforeCreate: "kept" }, signal));

it("keeps a pending message for reconciliation when the removal reply is lost", ({
  signal,
}) => stagedSend({ beforeCreate: "uncertain" }, signal));
