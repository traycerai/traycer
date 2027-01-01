import { it } from "vitest";
import { sendWhileCreating } from "./landing-composer-staged-placement-fixture";

it.for(["model", "harness", "chosenAccount"] as const)(
  "does not send a %s changed after the press",
  (pick, { signal }) => sendWhileCreating(pick, signal),
);
