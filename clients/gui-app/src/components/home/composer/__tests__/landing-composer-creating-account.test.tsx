import { it } from "vitest";
import { sendWhileCreating } from "./landing-composer-staged-placement-fixture";
// Transform the composer at collection. Each case loads fresh stores after installing the desktop bridge.
import "../landing-composer";

it("does not check again when the account moved by itself", ({ signal }) =>
  sendWhileCreating("movedAccount", signal));

it("does not send an account picked while the draft was being admitted", ({
  signal,
}) => sendWhileCreating("heldAccount", signal));
