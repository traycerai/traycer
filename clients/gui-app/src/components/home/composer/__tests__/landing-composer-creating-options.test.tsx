import { it } from "vitest";
import { sendWhileCreating } from "./landing-composer-staged-placement-fixture";

it.for(["reasoning", "speed", "ultracode"] as const)(
  "does not send a %s setting changed after the press",
  (pick, { signal }) => sendWhileCreating(pick, signal),
);
