import { it } from "vitest";
import { stagedSend } from "./landing-composer-staged-placement-fixture";

it("restores the draft after a lost retirement check", ({ signal }) =>
  stagedSend({ beforeCreate: "kept", challenge: "ipc" }, signal));

it("points to Drafts when retirement is still unavailable", ({ signal }) =>
  stagedSend({ beforeCreate: "kept", challenge: "unavailable" }, signal));
