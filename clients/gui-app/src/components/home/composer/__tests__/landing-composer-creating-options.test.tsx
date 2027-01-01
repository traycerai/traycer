import { it } from "vitest";
import { sendWhileCreating } from "./landing-composer-staged-placement-fixture";
// Transform the composer at collection. Each case loads fresh stores after installing the desktop bridge.
import "../landing-composer";

it.for(["reasoning", "speed", "ultracode"] as const)(
  "does not send a %s setting changed after the press",
  (pick, { signal }) => sendWhileCreating(pick, signal),
);
