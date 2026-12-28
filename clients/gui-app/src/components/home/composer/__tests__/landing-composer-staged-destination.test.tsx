import { it } from "vitest";
import { stagedSend } from "./landing-composer-staged-placement-fixture";

it("keeps a second press off the existing computer while reconciliation conflicts", ({
  signal,
}) => stagedSend({ beforeCreate: "kept", challenge: "press" }, signal));
