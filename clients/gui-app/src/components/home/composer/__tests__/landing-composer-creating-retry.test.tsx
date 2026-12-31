import { it } from "vitest";
import { sendWhileCreating } from "./landing-composer-staged-placement-fixture";
// Transform the composer at collection. Each case loads fresh stores after installing the desktop bridge.
import "../landing-composer";

it("gives one refusal if the second check also loses its settings", ({
  signal,
}) => sendWhileCreating("secondChange", signal));

it("honors Cancel during the second check", ({ signal }) =>
  sendWhileCreating("cancel", signal));

it("lets a newer Send take the draft instead of the older press", ({
  signal,
}) => sendWhileCreating("newer", signal));
