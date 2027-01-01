import { it } from "vitest";
import { sendWhileCreating } from "./landing-composer-staged-placement-fixture";
// Transform the composer at collection. Each case loads fresh stores after installing the desktop bridge.
import "../landing-composer";

it("explains a sandbox that rested while Send was checking", ({ signal }) =>
  sendWhileCreating("rested", signal));

it("explains a stage the app let go of with no press", ({ signal }) =>
  sendWhileCreating("released", signal));
